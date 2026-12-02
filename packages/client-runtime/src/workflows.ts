import type {
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunReference,
  WorkflowRunsSnapshot,
  WorkflowRunSubject,
  WorkflowStep,
  WorkflowSummary,
} from "@t3tools/contracts";

export interface WorkflowQuestionChoice {
  readonly value: string;
  readonly description: string | null;
  readonly requireReason: boolean;
}

export interface WorkflowQuestionLink {
  readonly label: string;
  readonly url: string;
}

export interface WorkflowQuestionView {
  readonly title: string;
  readonly choices: ReadonlyArray<WorkflowQuestionChoice>;
  readonly body: string | null;
  readonly links: ReadonlyArray<WorkflowQuestionLink>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

function isWebUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/** The parts of an `ask` request that can be safely shown to a person. */
export function readWorkflowQuestion(question: WorkflowQuestion): WorkflowQuestionView {
  const choices = field(question.request, "choices");
  const details = field(question.request, "choiceDetails");
  const links = field(question.request, "links");
  const detailOf = (value: string) =>
    Array.isArray(details) ? details.find((detail) => field(detail, "value") === value) : undefined;

  return {
    title: text(field(question.request, "title")) ?? question.name,
    choices: Array.isArray(choices)
      ? choices.flatMap((choice): WorkflowQuestionChoice[] => {
          if (typeof choice !== "string") return [];
          const detail = detailOf(choice);
          return [
            {
              value: choice,
              description: text(field(detail, "description")),
              requireReason: field(detail, "requireReason") === true,
            },
          ];
        })
      : [],
    body: text(field(field(question.request, "data"), "body")),
    links: Array.isArray(links)
      ? links.flatMap((link): WorkflowQuestionLink[] => {
          const label = text(field(link, "label"));
          const url = field(link, "url");
          return label !== null && typeof url === "string" && isWebUrl(url) ? [{ label, url }] : [];
        })
      : [],
  };
}

/** Live runs are read again on every list update; ended runs only on their own last change. */
export function workflowRunRefreshKey(
  snapshot: WorkflowRunsSnapshot | undefined,
  runId: string,
): unknown {
  const run = snapshot?.runs.find((candidate) => candidate.runId === runId);
  return run === undefined || run.endedAt === null ? snapshot : run.updatedAt;
}

export interface WorkflowRunNode {
  readonly run: WorkflowRun;
  readonly children: ReadonlyArray<WorkflowRunNode>;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
}

export interface WorkflowSection {
  readonly name: string;
  readonly triggers: ReadonlyArray<string> | null;
  readonly active: ReadonlyArray<WorkflowRunNode>;
  readonly finished: ReadonlyArray<WorkflowRunNode>;
  readonly invokedOnly: boolean;
  readonly neverRan: boolean;
}

export interface WorkflowRunGroups {
  readonly needsYou: ReadonlyArray<WorkflowRunNode>;
  readonly workflows: ReadonlyArray<WorkflowSection>;
}

function needsPerson(node: WorkflowRunNode): boolean {
  return (
    node.questions.length > 0 || node.run.status === "paused" || node.children.some(needsPerson)
  );
}

/** Groups runs under the run that invoked them and surfaces any work waiting on a person. */
export function groupWorkflowRuns(
  workflows: ReadonlyArray<WorkflowSummary>,
  runs: ReadonlyArray<WorkflowRun>,
  questions: ReadonlyArray<WorkflowQuestion>,
): WorkflowRunGroups {
  const listed = new Set(runs.map((run) => run.runId));
  const childrenOf = new Map<string, WorkflowRun[]>();
  const roots: WorkflowRun[] = [];

  for (const run of runs) {
    if (run.parentRunId === null || !listed.has(run.parentRunId)) {
      roots.push(run);
      continue;
    }
    const siblings = childrenOf.get(run.parentRunId);
    if (siblings === undefined) childrenOf.set(run.parentRunId, [run]);
    else siblings.push(run);
  }

  const nodeFor = (run: WorkflowRun, ancestors: ReadonlySet<string>): WorkflowRunNode => {
    if (ancestors.has(run.runId)) return { run, questions: [], children: [] };
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(run.runId);
    const children = (childrenOf.get(run.runId) ?? [])
      .slice()
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
      .map((child) => nodeFor(child, nextAncestors));
    return {
      run,
      questions: questions.filter((question) => question.runId === run.runId),
      children,
    };
  };

  const needsYou: WorkflowRunNode[] = [];
  const sections = new Map<string, { active: WorkflowRunNode[]; finished: WorkflowRunNode[] }>();
  const sectionOf = (name: string) => {
    const known = sections.get(name);
    if (known !== undefined) return known;
    const created = { active: [], finished: [] };
    sections.set(name, created);
    return created;
  };

  for (const root of roots.map((run) => nodeFor(run, new Set()))) {
    if (needsPerson(root)) needsYou.push(root);
    else if (root.run.endedAt === null) sectionOf(root.run.workflow).active.push(root);
    else sectionOf(root.run.workflow).finished.push(root);
  }

  const registered = new Map(workflows.map((workflow) => [workflow.name, workflow]));
  const hasRuns = new Set(runs.map((run) => run.workflow));
  const hasRootRuns = new Set(roots.map((run) => run.workflow));
  const names = new Set([...sections.keys(), ...registered.keys(), ...hasRuns]);
  const rank = (name: string) => {
    const section = sections.get(name);
    if (section !== undefined && section.active.length > 0) return 0;
    return section !== undefined && section.finished.length > 0 ? 1 : 2;
  };

  return {
    needsYou,
    workflows: [...names]
      .map((name): WorkflowSection => ({
        name,
        triggers: registered.get(name)?.triggers ?? null,
        active: sections.get(name)?.active ?? [],
        finished: sections.get(name)?.finished ?? [],
        invokedOnly: hasRuns.has(name) && !hasRootRuns.has(name),
        neverRan: !hasRuns.has(name),
      }))
      .sort(
        (left, right) => rank(left.name) - rank(right.name) || left.name.localeCompare(right.name),
      ),
  };
}

function flattenWorkflowRunNodes(
  nodes: ReadonlyArray<WorkflowRunNode>,
): ReadonlyArray<WorkflowRunNode> {
  return nodes.flatMap((node) => [node, ...flattenWorkflowRunNodes(node.children)]);
}

export function allWorkflowRunNodes(groups: WorkflowRunGroups): ReadonlyArray<WorkflowRunNode> {
  return flattenWorkflowRunNodes([
    ...groups.needsYou,
    ...groups.workflows.flatMap((section) => [...section.active, ...section.finished]),
  ]);
}

export function defaultWorkflowRunId(groups: WorkflowRunGroups): string | null {
  const waiting = flattenWorkflowRunNodes(groups.needsYou).find(
    (node) => node.questions.length > 0 || node.run.status === "paused",
  );
  return (
    waiting?.run.runId ??
    groups.workflows.find((section) => section.active.length > 0)?.active[0]?.run.runId ??
    groups.workflows
      .flatMap((section) => section.finished)
      .slice()
      .sort((left, right) => right.run.updatedAt.localeCompare(left.run.updatedAt))[0]?.run.runId ??
    null
  );
}

export function workflowTriggerLine(section: WorkflowSection): string {
  if (section.triggers === null) return "No longer registered on this server";
  if (section.invokedOnly) return "Runs as part of other workflows";
  return section.triggers.length === 0
    ? "Started by hand"
    : `Starts on ${section.triggers.join(", ")}`;
}

export type WorkflowListTab = "needs-you" | "running" | "all";

export function workflowRunLists(
  groups: WorkflowRunGroups,
): Readonly<Record<WorkflowListTab, ReadonlyArray<WorkflowRunNode>>> {
  const byChange = (nodes: ReadonlyArray<WorkflowRunNode>) =>
    [...nodes].sort((left, right) => right.run.updatedAt.localeCompare(left.run.updatedAt));
  const running = groups.workflows.flatMap((section) => section.active);
  const finished = groups.workflows.flatMap((section) => section.finished);
  return {
    "needs-you": byChange(groups.needsYou),
    running: byChange(running),
    all: [...byChange(groups.needsYou), ...byChange(running), ...byChange(finished)],
  };
}

export function workflowRunInvolves(node: WorkflowRunNode, workflow: string): boolean {
  return (
    node.run.workflow === workflow ||
    node.children.some((child) => workflowRunInvolves(child, workflow))
  );
}

export const WORKFLOW_OTHER_KIND = "";

export interface WorkflowQuestionKind {
  readonly kind: string;
  readonly label: string | null;
  readonly count: number;
}

function workflowListedKind(
  workflows: ReadonlyArray<WorkflowSummary>,
  node: WorkflowRunNode,
  question: WorkflowQuestion,
): string {
  const declared = workflows.find((workflow) => workflow.name === node.run.workflow)?.asks ?? [];
  return question.kind !== undefined && declared.some(({ kind }) => kind === question.kind)
    ? question.kind
    : WORKFLOW_OTHER_KIND;
}

export function workflowRunAskingKind(
  workflows: ReadonlyArray<WorkflowSummary>,
  nodes: ReadonlyArray<WorkflowRunNode>,
  kind: string,
): WorkflowRunNode | null {
  return (
    flattenWorkflowRunNodes(nodes).find((node) =>
      node.questions.some((question) => workflowListedKind(workflows, node, question) === kind),
    ) ?? null
  );
}

export function workflowQuestionKinds(
  sources: ReadonlyArray<{
    readonly workflows: ReadonlyArray<WorkflowSummary>;
    readonly nodes: ReadonlyArray<WorkflowRunNode>;
  }>,
  picked: string | null = null,
): ReadonlyArray<WorkflowQuestionKind> {
  const counts = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const { workflows, nodes } of sources) {
    for (const node of flattenWorkflowRunNodes(nodes)) {
      for (const question of node.questions) {
        const kind = workflowListedKind(workflows, node, question);
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
      }
    }
    for (const workflow of workflows) {
      for (const { kind, label } of workflow.asks ?? []) {
        if (!labels.has(kind)) labels.set(kind, label);
      }
    }
  }
  if (picked !== null && !counts.has(picked)) counts.set(picked, 0);
  const other = counts.get(WORKFLOW_OTHER_KIND);
  counts.delete(WORKFLOW_OTHER_KIND);
  if (counts.size === 0 && picked === null) return [];
  const order = [...new Set([...labels.keys(), ...counts.keys()])];
  return [
    ...order.flatMap((kind) => {
      const count = counts.get(kind);
      return count === undefined ? [] : [{ kind, label: labels.get(kind) ?? kind, count }];
    }),
    ...(other === undefined ? [] : [{ kind: WORKFLOW_OTHER_KIND, label: null, count: other }]),
  ];
}

export function workflowRunAsksKind(
  workflows: ReadonlyArray<WorkflowSummary>,
  node: WorkflowRunNode,
  kind: string,
): boolean {
  return workflowRunAskingKind(workflows, [node], kind) !== null;
}

export function defaultWorkflowListTab(groups: WorkflowRunGroups): WorkflowListTab {
  if (groups.needsYou.length > 0) return "needs-you";
  return groups.workflows.some((section) => section.active.length > 0) ? "running" : "all";
}

export function workflowChip(name: string): { readonly letters: string; readonly tone: number } {
  const parts = name.split(/[^\p{L}\p{N}]+/u).filter((part) => part !== "");
  const letters =
    parts.length > 1
      ? `${[...parts[0]!][0] ?? ""}${[...parts[1]!][0] ?? ""}`
      : [...(parts[0] ?? name)].slice(0, 2).join("");
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  return { letters: letters.toUpperCase(), tone: hash % 5 };
}

export type WorkflowRunTone = "input" | "failed" | "working" | "quiet" | "done";

export function workflowRunState(node: WorkflowRunNode): {
  readonly word: string;
  readonly tone: WorkflowRunTone;
} {
  const { run } = node;
  if (node.questions.length > 0) return { word: "Needs you", tone: "input" };
  switch (run.status) {
    case "paused":
      return { word: "Paused", tone: "failed" };
    case "running":
      return { word: "Working", tone: "working" };
    case "waiting": {
      const detail = run.detail ?? "";
      if (detail.startsWith("agent ")) return { word: "Working", tone: "working" };
      if (detail.startsWith("sleep ") || detail.startsWith("queue ")) {
        return { word: detail.startsWith("sleep ") ? "Sleeping" : "Queued", tone: "quiet" };
      }
      return node.children.some(needsPerson)
        ? { word: "Needs you", tone: "input" }
        : { word: "Waiting", tone: "quiet" };
    }
    case "completed":
      return { word: "Done", tone: "done" };
    case "stopped":
      return { word: "Stopped", tone: "quiet" };
    case "skipped":
      return { word: "Skipped", tone: "quiet" };
    case "cancelled":
      return { word: "Cancelled", tone: "quiet" };
  }
}

const firstLine = (value: string) =>
  value
    .trim()
    .split(/\r\n?|\n/, 1)[0]!
    .trim();

export function workflowRunNow(node: WorkflowRunNode): string {
  const { run } = node;
  const detail = run.detail?.trim() ?? "";
  const asked = node.questions[0];
  if (asked !== undefined) {
    const more = node.questions.length - 1;
    return more > 0
      ? `Asks: ${readWorkflowQuestion(asked).title} and ${more} more`
      : `Asks: ${readWorkflowQuestion(asked).title}`;
  }
  const below = flattenWorkflowRunNodes(node.children);
  const holding = below.find(
    (child) => child.questions.length > 0 || child.run.status === "paused",
  );
  switch (run.status) {
    case "paused":
      return detail === "" ? "A step failed" : firstLine(detail);
    case "running":
      return "Running its own steps";
    case "waiting": {
      if (holding !== undefined) return `${holding.run.title}: ${workflowRunNow(holding)}`;
      if (detail.startsWith("agent ")) return `${detail.slice(6)} is working`;
      if (detail.startsWith("sleep ")) return `Sleeping at ${detail.slice(6)}`;
      if (detail.startsWith("queue ")) return `Queued for ${detail.slice(6)}`;
      const open = below.filter((child) => child.run.endedAt === null);
      if (open.length === 1) return `Runs ${open[0]!.run.title}`;
      if (open.length > 1) return `${open.length} runs under way`;
      return detail === "" ? "Waiting" : `Waiting for ${detail}`;
    }
    case "completed": {
      const line = workflowResultLines(run.result)[0];
      return line === undefined
        ? "Finished"
        : firstLine(line.label === null ? line.value : `${line.label}: ${line.value}`);
    }
    case "stopped":
    case "skipped":
    case "cancelled":
      return detail === "" ? "Ended early" : firstLine(detail);
  }
}

export function workflowResultLines(
  result: WorkflowRun["result"],
): ReadonlyArray<{ readonly label: string | null; readonly value: string }> {
  if (result === null) return [];
  if (typeof result !== "object") return [{ label: null, value: String(result) }];
  if (Array.isArray(result)) return [{ label: null, value: JSON.stringify(result) }];
  return Object.entries(result).map(([label, value]) => ({
    label,
    value: typeof value === "string" ? value : JSON.stringify(value),
  }));
}

const QUICK_STEP_MS = 1_000;

export interface WorkflowBeat {
  readonly kind: WorkflowStep["kind"] | "run";
  readonly name: string;
  readonly status: WorkflowStep["status"];
  readonly attempts: number;
  readonly detail: string | null;
  readonly result: WorkflowStep["result"];
  readonly said: string | null;
  readonly ahead: number | undefined;
  readonly startMs: number;
  readonly endMs: number;
  readonly thread: { readonly threadId: string; readonly environmentId: string | null } | null;
  readonly childRun: WorkflowRun | null;
  readonly parallel: boolean;
}

export interface WorkflowQuickSteps {
  readonly kind: "quick";
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly startMs: number;
  readonly endMs: number;
}

export type WorkflowTimelineRow = WorkflowBeat | WorkflowQuickSteps;

export interface WorkflowTimeline {
  readonly rows: ReadonlyArray<WorkflowTimelineRow>;
  readonly startMs: number;
  readonly endMs: number;
}

function timestamp(value: string, fallback: number): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Turns short bookkeeping steps into one row and keeps work that takes time as a beat. */
export function buildWorkflowTimeline(input: {
  readonly run: Pick<WorkflowRun, "runId" | "startedAt" | "endedAt">;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly children: ReadonlyArray<WorkflowRun>;
  readonly nowMs: number;
}): WorkflowTimeline {
  const childByStep = new Map<string, WorkflowRun>();
  for (const child of input.children) {
    if (child.parentRunId === input.run.runId && child.parentStep !== null) {
      childByStep.set(child.parentStep, child);
    }
  }
  const startMs = timestamp(input.run.startedAt, input.nowMs);
  const latestStep = input.steps.reduce(
    (latest, step) => Math.max(latest, timestamp(step.endedAt ?? step.startedAt, startMs)),
    startMs,
  );
  const nowMs = Math.max(input.nowMs, startMs, latestStep);
  const endMs = input.run.endedAt === null ? nowMs : timestamp(input.run.endedAt, nowMs);
  const rows: WorkflowTimelineRow[] = [];
  const beats: WorkflowBeat[] = [];
  let quick: WorkflowStep[] = [];

  const flush = () => {
    if (quick.length === 0) return;
    const first = quick[0]!;
    const last = quick[quick.length - 1]!;
    rows.push({
      kind: "quick",
      steps: quick,
      startMs: timestamp(first.startedAt, startMs),
      endMs: timestamp(last.endedAt ?? last.startedAt, startMs),
    });
    quick = [];
  };

  for (const step of input.steps) {
    const start = timestamp(step.startedAt, startMs);
    const end = step.endedAt === null ? nowMs : timestamp(step.endedAt, start);
    const childRun = step.kind === "wait" ? (childByStep.get(step.name) ?? null) : null;
    if (step.kind === "step" && step.name.endsWith("/start")) {
      if (childByStep.has(step.name.slice(0, -"/start".length))) continue;
    }
    const isBeat =
      (step.kind !== "step" && step.kind !== "queue") ||
      step.status !== "completed" ||
      step.attempts > 1 ||
      end - start >= QUICK_STEP_MS;
    if (!isBeat) {
      quick.push(step);
      continue;
    }

    flush();
    const beat: WorkflowBeat = {
      kind: childRun === null ? step.kind : "run",
      name: step.name,
      status: step.status,
      attempts: step.attempts,
      detail: step.detail,
      result: step.result,
      said: step.said,
      ahead: step.ahead,
      startMs: start,
      endMs: Math.max(start, end),
      thread:
        step.threadId === null
          ? null
          : { threadId: step.threadId, environmentId: step.environmentId },
      childRun,
      parallel: false,
    };
    beats.push(beat);
    rows.push(beat);
  }
  flush();

  const openEnd = (beat: WorkflowBeat) =>
    beat.status === "running" ? Number.POSITIVE_INFINITY : beat.endMs;
  const overlaps = (left: WorkflowBeat, right: WorkflowBeat) =>
    left !== right && left.startMs < openEnd(right) && right.startMs < openEnd(left);
  return {
    rows: rows.map((row) =>
      row.kind === "quick"
        ? row
        : { ...row, parallel: beats.some((other) => overlaps(row, other)) },
    ),
    startMs: Math.min(startMs, ...beats.map((beat) => beat.startMs)),
    endMs: Math.max(endMs, ...beats.map((beat) => beat.endMs), startMs + 1),
  };
}

export interface WorkflowTogether {
  readonly kind: "together";
  readonly beats: ReadonlyArray<WorkflowBeat>;
}

export type WorkflowFeedRow = WorkflowTimelineRow | WorkflowTogether;

export function buildWorkflowFeed(timeline: WorkflowTimeline): ReadonlyArray<WorkflowFeedRow> {
  const rows: WorkflowFeedRow[] = [];
  let together: WorkflowBeat[] = [];
  let until = 0;
  const openEnd = (beat: WorkflowBeat) =>
    beat.status === "running" ? Number.POSITIVE_INFINITY : beat.endMs;
  const flush = () => {
    if (together.length === 1) rows.push(together[0]!);
    else if (together.length > 1) rows.push({ kind: "together", beats: together });
    together = [];
  };

  for (const row of timeline.rows) {
    if (row.kind === "quick") {
      flush();
      rows.push(row);
      continue;
    }
    if (together.length > 0 && row.parallel && row.startMs < until) {
      together.push(row);
      until = Math.max(until, openEnd(row));
    } else {
      flush();
      together = [row];
      until = openEnd(row);
    }
  }
  flush();
  return rows;
}

const beatsOf = (rows: ReadonlyArray<WorkflowFeedRow>) =>
  rows.flatMap((row) => (row.kind === "quick" ? [] : row.kind === "together" ? row.beats : [row]));

export function workflowPausedBeat(
  rows: ReadonlyArray<WorkflowFeedRow>,
  status: WorkflowRun["status"],
): WorkflowBeat | null {
  if (status !== "paused") return null;
  const beats = beatsOf(rows);
  const failed = [...beats].reverse().find((beat) => beat.status === "failed");
  if (failed === undefined) return null;
  const wentOn = rows.some((row) =>
    row.kind === "together"
      ? row.beats.some((beat) => beat !== failed && beat.startMs >= failed.endMs)
      : row !== failed && row.startMs >= failed.endMs,
  );
  return wentOn ? null : failed;
}

export function workflowFlowFocus(input: {
  readonly rows: ReadonlyArray<WorkflowFeedRow>;
  readonly status: WorkflowRun["status"];
  readonly ended: boolean;
  readonly questions: ReadonlyArray<string>;
}): string | null {
  const beats = beatsOf(input.rows);
  const asked = input.questions[0];
  if (asked !== undefined) {
    const at = beats.find(
      (beat) =>
        beat.kind === "ask" && beat.status === "running" && input.questions.includes(beat.name),
    );
    return at === undefined ? `question:${asked}` : `step:${at.name}`;
  }
  if (input.status === "paused") {
    const failed = workflowPausedBeat(input.rows, input.status);
    return failed === null ? "pause" : `step:${failed.name}`;
  }
  if (input.ended) return "end";
  const running = [...beats].reverse().find((beat) => beat.status === "running");
  const last = running ?? beats[beats.length - 1];
  return last === undefined ? null : `step:${last.name}`;
}

export function workflowAnswer(result: WorkflowStep["result"]): {
  readonly choice: string;
  readonly reason: string | null;
  readonly answeredBy: string | null;
  readonly answeredBySession: string | null;
  readonly answeredAt: string | null;
} | null {
  const choice = field(result, "choice");
  return typeof choice === "string"
    ? {
        choice,
        reason: text(field(result, "reason")),
        answeredBy: text(field(result, "answeredBy")),
        answeredBySession: text(field(result, "answeredBySession")),
        answeredAt: text(field(result, "answeredAt")),
      }
    : null;
}

export function workflowWithdrawal(
  result: WorkflowStep["result"],
): { readonly by: string; readonly reason: string | null } | null {
  const withdrawn = field(result, "withdrawn");
  const by = field(withdrawn, "by");
  return typeof by === "string" ? { by, reason: text(field(withdrawn, "reason")) } : null;
}

export function isOwnWorkflowAnswer(
  answer: { readonly answeredBySession: string | null },
  sessionId: string | null | undefined,
): boolean {
  return answer.answeredBySession !== null && answer.answeredBySession === sessionId;
}

const FACT_LENGTH = 48;
const FACTS_SHOWN = 6;
const PROSE_LENGTH = 80;

function words(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();
}

function factValue(value: unknown): string | null {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed !== "" && trimmed.length <= FACT_LENGTH && !trimmed.includes("\n")
      ? trimmed
      : null;
  }
  if (Array.isArray(value) && value.length > 0 && value.length <= 4) {
    const parts = value.map(factValue);
    if (parts.some((part) => part === null)) return null;
    const joined = parts.join(", ");
    return joined.length <= FACT_LENGTH ? joined : null;
  }
  return null;
}

export function workflowAgentSummary(beat: Pick<WorkflowBeat, "result" | "said">): {
  readonly said: string | null;
  readonly facts: ReadonlyArray<{ readonly label: string; readonly value: string }>;
} {
  const kept = beat.said?.trim() ?? "";
  if (typeof beat.result === "string") {
    return {
      said: kept !== "" ? kept : beat.result.trim() === "" ? null : beat.result.trim(),
      facts: [],
    };
  }
  if (beat.result === null || typeof beat.result !== "object" || Array.isArray(beat.result)) {
    return { said: kept === "" ? null : kept, facts: [] };
  }
  const entries = Object.entries(beat.result);
  const prose =
    kept !== ""
      ? null
      : (entries
          .filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === "string" && entry[1].trim().length >= PROSE_LENGTH,
          )
          .slice()
          .sort((left, right) => right[1].length - left[1].length)[0] ?? null);
  return {
    said: kept !== "" ? kept : (prose?.[1].trim() ?? null),
    facts: entries
      .flatMap(([key, value]) => {
        const summary = factValue(value);
        return summary === null ? [] : [{ label: words(key), value: summary }];
      })
      .slice(0, FACTS_SHOWN),
  };
}

export function workflowSaidStart(said: string, limit: number): string | null {
  if (said.length <= limit) return null;
  const paragraphs = said.split(/\n{2,}/);
  let kept = paragraphs[0]!;
  for (const paragraph of paragraphs.slice(1)) {
    if (kept.length + paragraph.length + 2 > limit) break;
    kept = `${kept}\n\n${paragraph}`;
  }
  if (kept.length > limit * 2) {
    const space = kept.lastIndexOf(" ", limit);
    const before = kept.charCodeAt(limit - 1);
    const cutsSurrogatePair = before >= 0xd800 && before <= 0xdbff;
    const end = space > 0 ? space : cutsSurrogatePair ? limit - 1 : limit;
    kept = `${kept.slice(0, end)}…`;
  }
  return kept === said ? null : kept;
}

export function workflowReferenceThreadId(reference: WorkflowRunSubject): string | null {
  const threadId = field(reference.address, "threadId");
  return reference.kind === "thread" && typeof threadId === "string" ? threadId : null;
}

export function workflowReferenceLabel(reference: WorkflowRunSubject): string {
  if (reference.title !== "") return reference.title;
  if (reference.url !== null) {
    try {
      return new URL(reference.url).host || reference.kind;
    } catch {
      return reference.kind;
    }
  }
  return reference.kind;
}

export function workflowStepReferences(
  references: ReadonlyArray<WorkflowRunReference>,
  step: string,
): ReadonlyArray<WorkflowRunReference> {
  return references.filter((reference) => reference.steps.includes(step));
}

export function workflowStepTime(ms: number): string {
  const safeMs = Math.max(0, ms);
  if (safeMs < 9_950 && safeMs % 1_000 !== 0) {
    return `${(Math.max(safeMs, 100) / 1_000).toFixed(1)}s`;
  }
  const seconds = Math.round(safeMs / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainder}s`;
  const hours = Math.floor(minutes / 60);
  const minutesRemainder = minutes % 60;
  return minutesRemainder === 0 ? `${hours}h` : `${hours}h ${minutesRemainder}m`;
}

function closingBracket(text: string, start: number): number | null {
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "[") depth += 1;
    else if (char === "]") {
      if (depth === 0) return index;
      depth -= 1;
    }
  }
  return null;
}

function closingDestination(text: string, start: number): number | null {
  if (text[start] !== "(") return null;
  let depth = 0;
  let angle = false;
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "<" && depth === 0) angle = true;
    else if (char === ">" && angle) angle = false;
    else if (!angle && char === "(") depth += 1;
    else if (!angle && char === ")") {
      if (depth === 0) return index + 1;
      depth -= 1;
    }
    if (char === "\n" || char === "\r") return null;
  }
  return null;
}

function stripMarkdownLinks(source: string): string {
  let output = "";
  for (let index = 0; index < source.length;) {
    const image = source[index] === "!" && source[index + 1] === "[";
    const opener = source[index] === "[" ? index : image ? index + 1 : -1;
    if (opener >= 0) {
      const close = closingBracket(source, opener + 1);
      if (close !== null) {
        const end = closingDestination(source, close + 1);
        if (end !== null) {
          output += stripMarkdownLinks(source.slice(opener + 1, close));
          index = end;
          continue;
        }
      }
    }
    if (source[index] === "\\" && index + 1 < source.length) {
      output += source[index + 1];
      index += 2;
      continue;
    }
    output += source[index]!;
    index += 1;
  }
  return output;
}

/** The first prose sentence of an agent reply, with Markdown layout removed. */
export function workflowOneLine(source: string): string {
  let fence: string | null = null;
  let fenceQuoteDepth = 0;
  let indented: string | undefined;
  let line: string | undefined;

  for (const candidate of source.split(/\r\n?|\n/)) {
    const quote = /^(?: {0,3}>[ \t]?)+/.exec(candidate)?.[0] ?? "";
    const quoteDepth = [...quote].filter((character) => character === ">").length;
    const content = candidate.slice(quote.length);
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(content);
    if (quoteDepth < fenceQuoteDepth) fence = null;
    if (fence !== null) {
      if (
        quoteDepth === fenceQuoteDepth &&
        fenceMatch?.[1]?.startsWith(fence) &&
        /^[ \t]*$/.test(fenceMatch[2] ?? "")
      ) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch !== null && !(fenceMatch[1]![0] === "`" && fenceMatch[2]!.includes("`"))) {
      fence = fenceMatch[1]!;
      fenceQuoteDepth = quoteDepth;
      continue;
    }
    if (
      /^\s*$/.test(content) ||
      /^ {0,3}#{1,6}(?:[ \t]|$)/.test(content) ||
      /^[ \t]*\|/.test(candidate)
    ) {
      continue;
    }
    if (/^(?: {4}| {0,3}\t)/.test(content)) {
      indented ??= candidate;
      continue;
    }
    line = candidate;
    break;
  }

  const selected = (line ?? indented ?? "").trim();
  const code: string[] = [];
  const stripped = selected
    .replace(/^(?:>\s*)+/, "")
    .replace(/^([-*]|\d+\.)\s+/, "")
    .replace(/(`+)(.+?)\1(?!`)/g, (_match, _ticks: string, inner: string) => {
      const index = code.push(inner) - 1;
      return `\u0000${index}\u0000`;
    });
  const plain = stripMarkdownLinks(stripped)
    .replace(/(?<![\p{L}\p{M}\p{N}_/])(__|_)(\S(?:.*?\S)?)\1(?![\p{L}\p{M}\p{N}_/])/gu, "$2")
    .replace(
      /(?<![/\\*])(?!\*\.[\p{L}\p{N}_{*])(\*{1,3})(?![*/])(\S(?:.*?\S)??)(?<![/\\*])\1(?!\*)/gu,
      "$2",
    )
    .replace(/\u0000(\d+)\u0000/g, (match, index: string) => code[Number(index)] ?? match)
    .trim();
  const end = plain.search(/[.!?](\s|$)/);
  return end === -1 ? plain : plain.slice(0, end + 1);
}
