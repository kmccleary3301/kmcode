// oxlint-disable effecttsgo/node-builtin-import -- OMP's RPC client uses Node subprocess pipes and a private JSONL session.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as Schema from "effect/Schema";

interface OmpOptions {
  cwd: string;
  session: string;
  seedIds: ReadonlySet<string>;
  model: string;
  effort: string;
  overlay: string;
  extensions: readonly string[];
  policy: string;
  timeoutMs: number;
}
const frame = Schema.decodeUnknownSync(
  Schema.Struct({
    type: Schema.String,
    id: Schema.optional(Schema.String),
    success: Schema.optional(Schema.Boolean),
    error: Schema.optional(Schema.Unknown),
    data: Schema.optional(Schema.Unknown),
    status: Schema.optional(Schema.String),
    sessionSettled: Schema.optional(Schema.Boolean),
    agentInvoked: Schema.optional(Schema.Boolean),
  }),
);
const parseState = Schema.decodeUnknownSync(
  Schema.Struct({
    model: Schema.Struct({ provider: Schema.String, id: Schema.String }),
    thinkingLevel: Schema.String,
    sessionFile: Schema.String,
  }),
);
const parseCut = Schema.decodeUnknownSync(
  Schema.Struct({
    summary: Schema.String,
    firstKeptEntryId: Schema.String,
    tokensBefore: Schema.Number,
  }),
);
const metered = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  usage: Schema.Struct({
    input: Schema.Number,
    output: Schema.Number,
    cacheRead: Schema.Number,
    cacheWrite: Schema.Number,
    cost: Schema.optional(Schema.Struct({ total: Schema.Number })),
  }),
});
const parseEntry = Schema.decodeUnknownSync(
  Schema.Struct({
    type: Schema.String,
    id: Schema.optional(Schema.String),
    purpose: Schema.optional(Schema.String),
    message: Schema.optional(Schema.Unknown),
  }),
);
const assistant = Schema.Struct({ role: Schema.Literal("assistant"), stopReason: Schema.String });
const parseMetered = Schema.decodeUnknownSync(metered);
const parseText = Schema.decodeUnknownSync(Schema.Struct({ text: Schema.String }));

// One isolated process per cut or continuation, one outstanding request at a time. The
// fixtures fit protocol v1; no streaming deltas, session export or transcript RPC needed.
export async function openOmp(options: OmpOptions) {
  const cwd = await NodeFSP.realpath(options.cwd);
  const session = await NodeFSP.realpath(options.session);
  if (NodePath.dirname(session) !== cwd) throw new Error("Session outside trial directory");
  const args = [
    "--mode",
    "rpc",
    "--no-ui",
    "--no-title",
    "--session",
    session,
    "--session-dir",
    cwd,
    "--config",
    options.overlay,
    "--no-context-files",
    "--no-skills",
    "--no-extensions",
    ...options.extensions.flatMap((extension) => ["-e", extension]),
    "--tools",
    "km_recall",
    "--only-mcp",
    "__no_eval_servers__",
    "--model",
    options.model,
    "--thinking",
    options.effort,
    "--system-prompt",
    "You are a helpful assistant.",
  ];
  const deadline = AbortSignal.timeout(options.timeoutMs);
  const child = NodeChildProcess.spawn("omp", args, {
    cwd,
    env: { ...process.env, KM_OMP_MEMORY_POLICY: options.policy },
    stdio: ["pipe", "pipe", "ignore"],
    signal: deadline,
    killSignal: "SIGKILL",
  });
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let failure: Error | undefined;
  child.once("error", (error) => {
    failure = error;
  });
  child.stdin.once("error", (error) => {
    failure = error;
  });
  const lines = NodeReadline.createInterface({ input: child.stdout, crlfDelay: Infinity })[
    Symbol.asyncIterator
  ]();
  let sequence = 0;
  async function next() {
    const line = await lines.next();
    if (line.done) throw failure ?? new Error("OMP closed its RPC stream");
    return frame(JSON.parse(line.value));
  }
  async function command(type: string, params: object = {}) {
    const id = String(++sequence);
    child.stdin.write(JSON.stringify({ id, type, ...params }) + "\n");
    for (;;) {
      const event = await next();
      if (event.type !== "response" || event.id !== id) continue;
      if (!event.success) {
        const reason =
          typeof event.error === "string"
            ? event.error.match(
                /already compacted|nothing to compact|conversation changed|timed? ?out|no model selected|no (?:text|content)|empty (?:summary|response)|aborted|rate limit|context length|maximum context|model not found|insufficient (?:credit|balance)|summarization failed|stopReason: \w+|[45]\d\d\b/gi,
              )
            : null;
        throw new Error(
          `OMP rejected ${type} for ${options.model}: ${reason?.join(", ") || "RPC failure"}`,
        );
      }
      return event.data;
    }
  }
  async function close() {
    child.stdin.end();
    const grace = AbortSignal.timeout(2000);
    const kill = () => child.kill("SIGKILL");
    grace.addEventListener("abort", kill, { once: true });
    await exited;
    grace.removeEventListener("abort", kill);
  }
  try {
    while ((await next()).type !== "ready") {
      /* Startup notifications precede admission. */
    }
    const slash = options.model.indexOf("/");
    // Resuming another model's checkpoint can override CLI defaults. set_model also
    // waits for discovery of custom models not in the extension's static catalog.
    await command("set_model", {
      provider: options.model.slice(0, slash),
      modelId: options.model.slice(slash + 1),
      thinkingLevel: options.effort,
    });
    const state = parseState(await command("get_state"));
    const actual = `${state.model.provider}/${state.model.id}`;
    if (actual !== options.model || state.thinkingLevel !== options.effort) {
      throw new Error(
        `OMP selected ${actual} (${state.thinkingLevel}), expected ${options.model} (${options.effort})`,
      );
    }
    if ((await NodeFSP.realpath(state.sessionFile)) !== session)
      throw new Error("OMP opened a different checkpoint");
  } catch (error) {
    await close();
    throw error;
  }
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let cost: number | null = 0;
  async function collect(kind: "answer" | "compact") {
    // Shutdown flushes buffered model_usage entries. Never bill the historical messages.
    await close();
    // OMP may rewrite the session header and reserve a fixed-width title slot;
    // the input byte offset is not a stable boundary.
    const journal = await NodeFSP.readFile(session, "utf8");
    let seen = false;
    for (const line of journal.split("\n")) {
      if (!line.trim()) continue;
      const raw: unknown = JSON.parse(line);
      const entry = parseEntry(raw);
      if (entry.id && options.seedIds.has(entry.id)) continue;
      const isAnswer = entry.type === "message" && Schema.is(assistant)(entry.message);
      const isSummary = entry.type === "model_usage" && entry.purpose?.startsWith("compaction:");
      if (!isAnswer && !isSummary) continue;
      const call = parseMetered(isAnswer ? entry.message : raw);
      const model = `${call.provider}/${call.model}`;
      if (model !== options.model) throw new Error(`OMP used ${model}, expected ${options.model}`);
      if ((kind === "answer") !== isAnswer)
        throw new Error("Unexpected extra OMP maintenance or answer turn");
      seen = true;
      const u = call.usage;
      totals.input += u.input;
      totals.output += u.output;
      totals.cacheRead += u.cacheRead;
      totals.cacheWrite += u.cacheWrite;
      cost = cost !== null && u.cost?.total ? cost + u.cost.total : null;
    }
    if (!seen) throw new Error(`No journaled OMP ${kind} usage for ${options.model}`);
  }
  return {
    close,
    usage: () => ({ ...totals, cost }),
    async compact() {
      const cut = parseCut(await command("compact"));
      await collect("compact");
      return cut;
    },
    async answer(message: string) {
      await command("prompt", { message });
      for (;;) {
        const result = await next();
        if (result.type !== "prompt_result" || result.id !== String(sequence)) continue;
        if (!result.agentInvoked || result.status !== "completed")
          throw new Error(`OMP answer status: ${result.status}`);
        if (!result.sessionSettled)
          while ((await next()).type !== "session_settled") {
            /* Wait for all tool results. */
          }
        break;
      }
      const answer = parseText(await command("get_last_assistant_text"));
      await collect("answer");
      return answer;
    },
  };
}
