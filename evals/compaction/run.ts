// oxlint-disable effecttsgo/node-builtin-import -- Native CLI and temporary OMP session files.
import * as DateTime from "effect/DateTime";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { OMP_MEMORY_SOURCE } from "../../packages/provider-pi/src/server/ompMemoryExtension.ts";
import { cases, type ReplayCase, type ReplayTurn } from "./cases.ts";
import { openOmp } from "./omp.ts";

const arms = {
  A: { policy: "baseline", cut: "none" },
  B: { policy: "baseline", cut: "blocking" },
  C: { policy: "baseline", cut: "copy" },
  D: { policy: "prune", cut: "none" },
  E: { policy: "structured", cut: "copy" },
  F: { policy: "structured", cut: "external" },
  G: { policy: "adaptive", cut: "copy" },
} as const;
const { values } = NodeUtil.parseArgs({
  options: {
    list: { type: "boolean" },
    out: { type: "string" },
    model: { type: "string" },
    case: { type: "string" },
    arm: { type: "string" },
    summarizer: { type: "string" },
    samples: { type: "string", default: "1" },
    extension: { type: "string", multiple: true },
    effort: { type: "string", default: "high" },
  },
});
if (values.list) {
  process.stdout.write(cases.map((c) => c.id).join("\n") + "\n");
  process.exit(0);
}
const selected = cases.filter((c) => !values.case || c.id === values.case);
const variants = Object.entries(arms).filter(([id]) => !values.arm || id === values.arm);
const samples = Number(values.samples);
if (!selected.length || !variants.length || !Number.isSafeInteger(samples) || samples < 1) {
  throw new Error("Unknown case, arm or invalid sample count. See --list.");
}
if (
  !values.out ||
  !values.model?.includes("/") ||
  (variants.some(([, a]) => a.cut === "external") && !values.summarizer?.includes("/"))
) {
  throw new Error("Specify --out, --model provider/model and, for F, --summarizer provider/model");
}
const model = values.model;
const out = NodePath.resolve(values.out);
await NodeFSP.mkdir(out, { recursive: true });
const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "km-omp-replay-"));
const memory = NodePath.join(root, "memory.ts");
const guard = NodePath.join(root, "guard.ts");
const overlay = NodePath.join(root, "settings.yml");
const extensions = [
  ...(values.extension ?? []).map((path) => NodePath.resolve(path)),
  memory,
  guard,
];
const timeoutMs = 240_000;
const summaryMaxTokens = 6144;
const effort = values.effort;

// Give every model the same tool surface. Do not run a candidate's code or accept a
// response from a trial where the expected provider projection never ran.
const guardSource = `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
export default function guard(pi) {
  pi.on("session_start", async () => { await pi.setActiveTools(["km_recall"]); });
  pi.on("tool_call", event => event.toolName === "km_recall" ? undefined : { block: true, reason: "Replay is read-only." });
  pi.on("context", ({messages}, ctx) => {
    const active = pi.getActiveTools();
    const pruned = messages.filter(m => m.role === "toolResult" && m.content.some(b => b.type === "text" && b.text.includes("[Full output: km_recall"))).length;
    const ledger = messages.some(m => m.role === "branchSummary" && m.summary.startsWith("Archived observations"));
    writeFileSync(join(ctx.sessionManager.getCwd(), "projection.json"), JSON.stringify({active, ledger, pruned}));
  });
}`;

type Entry = { id: string; parentId: string | null; timestamp: string } & (
  | { type: "message"; message: object }
  | {
      type: "compaction";
      summary: string;
      tokensBefore: number;
      firstKeptEntryId: string;
      method: "soft";
    }
);
const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const emptyUsage = { ...zero, totalTokens: 0, cost: { ...zero, total: 0 } };
type Usage = ReturnType<Awaited<ReturnType<typeof openOmp>>["usage"]>;
function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost === null || b.cost === null ? null : a.cost + b.cost,
  };
}
// IDs and times are independent of the arm and random session id, including across cuts.
function replay(entries: Entry[], turns: readonly ReplayTurn[], stage: number, offset = 0) {
  const [provider, id] = model.split("/");
  const assistant = {
    role: "assistant",
    provider,
    model: id,
    usage: emptyUsage,
    api: provider === "openai-codex" ? "openai-codex-responses" : "openai-completions",
  };
  for (const [index, turn] of turns.entries()) {
    const key = stage * 100000 + (index + offset) * 2;
    function push(n: number, message: object) {
      const timestamp = Date.UTC(2026, 0, 1) + n;
      entries.push({
        type: "message",
        id: n.toString(16).padStart(8, "0"),
        parentId: entries.at(-1)?.id ?? null,
        timestamp: DateTime.formatIso(DateTime.makeUnsafe(timestamp)),
        message: { ...message, timestamp },
      });
    }
    const content = [{ type: "text", text: turn.text }];
    if (turn.role === "tool") {
      const call = { type: "toolCall", id: `call_${key}`, name: turn.name, arguments: turn.args };
      push(key, { ...assistant, content: [call], stopReason: "toolUse" });
      push(key + 1, {
        role: "toolResult",
        toolCallId: call.id,
        toolName: turn.name,
        content,
        isError: turn.failed,
      });
    } else {
      push(
        key,
        turn.role === "user"
          ? { role: "user", content }
          : { ...assistant, content, stopReason: "stop" },
      );
    }
  }
}

async function launch(entries: readonly Entry[], worker: string, policy: string) {
  const cwd = await NodeFSP.mkdtemp(NodePath.join(root, "trial-"));
  const session = NodePath.join(cwd, "trial.jsonl");
  const header = {
    type: "session",
    version: 3,
    cwd,
    id: NodeCrypto.randomUUID(),
    timestamp: DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 0, 1))),
  };
  await NodeFSP.writeFile(
    session,
    [header, ...entries].map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const omp = await openOmp({
    cwd,
    session,
    seedIds: new Set(entries.map((e) => e.id)),
    model: worker,
    policy,
    overlay,
    extensions,
    effort,
    timeoutMs,
  });
  return { omp, cwd };
}

async function prepare(c: ReplayCase, summarizer: string, blocking: boolean, policy: string) {
  const entries: Entry[] = [];
  const cuts = [];
  let usage: Usage = { ...zero, cost: 0 };
  for (const [stage, turns] of c.stages.entries()) {
    // Snapshot before the last timed test when its duration is known, otherwise
    // before the last update. A paired tool call/result is never cut in half.
    const timed = turns.findLastIndex(
      (t) => t.role === "tool" && /^Duration\s+[\d.]+s/m.test(t.text),
    );
    const split = blocking ? turns.length : timed > 0 ? timed : turns.length - 1;
    const suffix = turns.slice(split);
    // Replay in virtual time. Do not count the CPU time to construct a JS array as
    // work hidden by the summarizer. Unknown tool runtimes contribute no overlap.
    const replayMs = suffix.reduce((ms, turn) => {
      if (turn.role === "assistant") return ms + Math.ceil(turn.text.length / 5) * 50;
      const duration = turn.role === "tool" && /^Duration\s+(\d+(?:\.\d+)?)s/m.exec(turn.text);
      return duration ? ms + Math.round(Number(duration[1]) * 1000) : ms;
    }, 0);
    replay(entries, turns.slice(0, split), stage + 1);
    const { omp } = await launch(entries, summarizer, policy);
    try {
      const start = performance.now();
      const pending = omp.compact();
      replay(entries, suffix, stage + 1, split);
      const result = await pending;
      const end = performance.now();
      if (!result.summary.trim() || !entries.some((e) => e.id === result.firstKeptEntryId)) {
        throw new Error("Invalid compaction checkpoint");
      }
      const { firstKeptEntryId, tokensBefore, summary } = result;
      entries.push({
        type: "compaction",
        method: "soft",
        summary,
        firstKeptEntryId,
        tokensBefore,
        id: `ca${stage.toString().padStart(6, "0")}`,
        parentId: entries.at(-1)?.id ?? null,
        timestamp: DateTime.formatIso(
          DateTime.makeUnsafe(Date.UTC(2026, 0, 1) + (stage + 1) * 100000 + 99999),
        ),
      });
      const elapsedMs = Math.round(end - start);
      cuts.push({
        firstKeptEntryId,
        tokensBefore,
        chars: summary.length,
        elapsedMs,
        replayMs,
        modeledWaitMs: Math.max(0, elapsedMs - replayMs),
      });
      usage = addUsage(usage, omp.usage());
    } finally {
      await omp.close();
    }
  }
  return { entries, usage, cuts };
}

async function run(c: ReplayCase, sample: number) {
  const cache = new Map<string, Awaited<ReturnType<typeof prepare>>>();
  for (const [arm, variant] of variants) {
    const summarizer = variant.cut === "external" ? (values.summarizer ?? model) : model;
    const meta = {
      model,
      case: c.id,
      sample,
      arm,
      effort,
      timeoutMs,
      summaryMaxTokens,
      summarizer: variant.cut === "none" ? null : summarizer,
    };
    const path = NodePath.join(out, "samples.jsonl");
    try {
      const blocking = variant.cut === "blocking";
      const policy = variant.policy === "adaptive" ? "structured" : variant.policy;
      const key = JSON.stringify([summarizer, variant.cut === "none", blocking, policy]);
      let prepared = cache.get(key);
      if (!prepared) {
        if (variant.cut === "none") {
          const entries: Entry[] = [];
          for (const [stage, turns] of c.stages.entries()) replay(entries, turns, stage + 1);
          prepared = { entries, cuts: [], usage: { ...zero, cost: 0 } };
        } else {
          prepared = await prepare(c, summarizer, blocking, policy);
        }
        cache.set(key, prepared);
      }
      const { omp, cwd } = await launch(prepared.entries, model, variant.policy);
      try {
        const start = performance.now();
        const response = await omp.answer(c.prompt);
        const answerMs = Math.round(performance.now() - start);
        const projection = JSON.parse(
          await NodeFSP.readFile(NodePath.join(cwd, "projection.json"), "utf8"),
        );
        if (
          !projection.active.includes("km_recall") ||
          (policy === "structured" && !projection.ledger) ||
          (variant.policy === "prune" && !projection.pruned)
        )
          throw new Error("Expected memory projection not active: " + JSON.stringify(projection));
        const answerUsage = omp.usage();
        const row = {
          ...meta,
          ...c.grade(response.text),
          projection,
          cuts: prepared.cuts,
          answerMs,
          answerUsage,
          summaryUsage: prepared.usage,
          usage: addUsage(answerUsage, prepared.usage),
        };
        await NodeFSP.appendFile(path, JSON.stringify({ ...row, answer: response.text }) + "\n");
        process.stdout.write(JSON.stringify(row) + "\n");
      } finally {
        await omp.close();
      }
    } catch (error) {
      const row = { ...meta, error: error instanceof Error ? error.message : "Transport failure" };
      await NodeFSP.appendFile(path, JSON.stringify(row) + "\n");
      process.stderr.write(JSON.stringify(row) + "\n");
      process.exitCode = 1;
    }
  }
}

try {
  await NodeFSP.writeFile(memory, OMP_MEMORY_SOURCE);
  await NodeFSP.writeFile(guard, guardSource);
  await NodeFSP.writeFile(
    overlay,
    JSON.stringify({
      compaction: {
        methodOrder: ["soft"],
        asyncEnabled: false,
        idleEnabled: false,
        keepRecentTokens: 1024,
        summaryMaxTokens,
        autoContinue: false,
      },
      display: { stepSummaries: false },
    }),
  );
  for (let sample = 1; sample <= samples && !process.exitCode; sample++) {
    for (const c of selected) {
      await run(c, sample);
      if (process.exitCode) break;
    }
  }
} finally {
  await NodeFSP.rm(root, { recursive: true, force: true });
}
