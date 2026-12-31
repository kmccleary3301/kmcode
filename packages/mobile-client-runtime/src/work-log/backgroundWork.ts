import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2TurnItem as Item,
} from "@t3tools/contracts/orchestrationV2";
import { backgroundWorkHoldsCompletion } from "@t3tools/mobile-shared/orchestrationV2PendingBackgroundWork";
import { resolveT3McpToolId } from "@t3tools/mobile-shared/t3McpToolPresentation";
import * as DateTime from "effect/DateTime";
import { msg, mFallback, type M } from "gt-i18n";

import { asRecord } from "./presentation.ts";

type Dynamic = Extract<Item, { type: "dynamic_tool" }>;
type JobStatus = "running" | "completed" | "failed" | "stopped" | "unknown";
export interface WorkJob {
  readonly id: string;
  readonly type: string | null;
  readonly label: string | null;
  readonly status: JobStatus;
  readonly durationMs: number | null;
  readonly progress: number | null;
  readonly output: string | null;
}
export interface WorkJobs {
  readonly kind: "wait" | "background" | "completion";
  readonly jobs: readonly WorkJob[];
  readonly live: boolean;
  readonly snapshotAtMs: number;
  readonly elapsedMs: number | null;
  readonly interrupted: boolean;
  readonly empty: boolean;
  readonly timedOut: boolean;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() || null : null);
const duration = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

function status(value: unknown): JobStatus {
  switch (value) {
    case "pending":
    case "waiting":
    case "running":
      return "running";
    case "completed":
    case "failed":
      return value;
    case "cancelled":
    case "interrupted":
    case "stopped":
      return "stopped";
    default:
      return "unknown";
  }
}

export function jobStatusLabel(value: JobStatus, resolve: M = mFallback): string {
  switch (value) {
    case "running":
      return resolve(msg("Running"));
    case "completed":
      return resolve(msg("Completed"));
    case "failed":
      return resolve(msg("Failed"));
    case "stopped":
      return resolve(msg("Stopped"));
    case "unknown":
      return resolve(msg("Unknown"));
  }
}

export function backgroundStatusLabel(
  item: Pick<Item, "status"> | undefined,
  task: OrchestrationV2PendingBackgroundTask | undefined,
  resolve: M = mFallback,
) {
  if (item?.status === "idle") return resolve(msg("Idle"));
  if (item && !isOrchestrationV2WorkActive(item.status))
    return jobStatusLabel(status(item.status), resolve);
  if (task?.needsUserAction) return resolve(msg("Waiting on you"));
  if (item?.status === "pending") return resolve(msg("Queued"));
  return (item ? item.status === "waiting" : task && backgroundWorkHoldsCompletion([task]))
    ? resolve(msg("Waiting"))
    : resolve(msg("Running"));
}

export function isWaitTool(item: Item): boolean {
  if (item.type !== "dynamic_tool") return false;
  const name = item.toolName?.toLowerCase();
  return (
    name === "wait" ||
    (name === "hub" &&
      (asRecord(item.input)?.op === "wait" || asRecord(item.details)?.op === "wait")) ||
    resolveT3McpToolId(name) === "t3_thread_wait"
  );
}

export function outputTail(value: unknown): string | null {
  return typeof value === "string"
    ? value.slice(-1200).trim().split(/\r?\n/u).slice(-4).join("\n") || null
    : null;
}

function readJob(value: unknown): WorkJob | null {
  const row = asRecord(value);
  const id = text(row?.id) ?? text(row?.jobId);
  if (!id || !row) return null;
  const progress = duration(row.completionPercent);
  return {
    id,
    type: text(row.type),
    label: text(row.label),
    status: status(row.status),
    durationMs: duration(row.durationMs),
    progress: progress !== null && progress <= 100 ? progress : null,
    output:
      outputTail(row.resultText) ??
      outputTail(row.lastOutput) ??
      outputTail(row.output) ??
      outputTail(asRecord(row.widget)?.stage),
  };
}

function elapsed(item: Item, endMs: number): number | null {
  return item.startedAt === null ? null : duration(endMs - DateTime.toEpochMillis(item.startedAt));
}

// Older OMP reports carry the same snapshot only in Markdown. Parse section headers,
// keeping output fenced off from the next job's metadata.
function reportJobs(report: string): WorkJob[] {
  if (!/^## (?:Still Running|Completed) \(\d+\)/u.test(report)) return [];
  const jobs: WorkJob[] = [];
  const lines = report.slice(0, 128 * 1024).split(/\r?\n/u);

  let close: string | undefined;
  let output: string[] = [];
  for (const line of lines) {
    const current = jobs.at(-1);
    if (close) {
      if (line === close) {
        if (current && output.length) {
          jobs[jobs.length - 1] = { ...current, output: outputTail(output.join("\n")) };
        }
        close = undefined;
        output = [];
      } else {
        if (output.length === 4) output.shift();
        output.push(line);
      }
      continue;
    }
    if (line.startsWith("```") || line.startsWith("<tail ")) {
      close = line.startsWith("<") ? "</tail>" : "```";
      continue;
    }
    const done = /^### (\S+) \[([^\]]+)\] — (\w+)/u.exec(line);
    const running = /^- `([^`]+)` \[([^\]]+)\] — (.+)/u.exec(line);
    if (done || running) {
      const label = running?.[3]?.split(/ — /u)[0];
      const uptime = / — up ([\d.hms]+)/u.exec(line)?.[1];
      const seconds = uptime
        ? Array.from(uptime.matchAll(/(\d+(?:\.\d+)?)([hms])/gu)).reduce(
            (total, match) =>
              total + Number(match[1]) * (match[2] === "h" ? 3600 : match[2] === "m" ? 60 : 1),
            0,
          )
        : null;
      const next = readJob({
        id: done?.[1] ?? running?.[1],
        type: done?.[2] ?? running?.[2],
        status: done?.[3] ?? "running",
        label,
        durationMs: seconds === null ? null : seconds * 1000,
      });
      if (next) jobs.push(next);
    } else if (current && /^(?:Intent|Label|Error): /u.test(line)) {
      const value = text(line.slice(line.indexOf(":") + 1));
      jobs[jobs.length - 1] = line.startsWith("Error:")
        ? { ...current, output: value }
        : { ...current, label: current.label ?? value };
    }
  }
  return jobs;
}

function threadResult(value: unknown) {
  if (typeof value !== "string") return asRecord(value);
  if (value.length > 32768 || !value.startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

function waitJobs(item: Dynamic, details: Record<string, unknown> | null, report: string) {
  const input = asRecord(item.input);
  const args = asRecord(input?.args) ?? input;
  const threadId = text(args?.threadId);
  if (threadId && resolveT3McpToolId(item.toolName) === "t3_thread_wait") {
    const result = threadResult(item.output);
    return [
      readJob({
        id: threadId,
        type: "thread",
        label: result?.title,
        status:
          result?.status ?? (isOrchestrationV2WorkActive(item.status) ? "running" : undefined),
        output: result?.output,
      })!,
    ];
  }
  if (Array.isArray(details?.waited)) {
    const senders = new Map<string, WorkJob>();
    for (const reply of details.waited) {
      const message = asRecord(reply);
      const job = readJob({
        id: message?.from,
        type: "task",
        status: "completed",
        output: message?.body,
      });
      if (job) senders.set(job.id, job);
    }
    if (senders.size) return [...senders.values()];
  }
  const jobs = Array.isArray(details?.jobs)
    ? details.jobs.map(readJob).filter((job) => job !== null)
    : [];
  const reported = reportJobs(report);
  if (!jobs.length && reported.length) return reported;
  if (jobs.length) {
    const byId = new Map(reported.map((job) => [job.id, job]));
    return jobs.map((job) => {
      const extra = byId.get(job.id);
      return extra?.output ? { ...job, output: extra.output } : job;
    });
  }
  const ids = Array.isArray(args?.ids)
    ? args.ids
    : report.startsWith("No service finished")
      ? Array.from(report.matchAll(/`proc:\/\/([^`/]+)`/gu), (match) => match[1])
      : [];
  return ids.flatMap((id: unknown) => {
    const job = readJob({
      id,
      status:
        isOrchestrationV2WorkActive(item.status) || report.startsWith("No service finished")
          ? "running"
          : undefined,
    });
    return job ? [job] : [];
  });
}

function commandJobs(item: Extract<Item, { type: "command_execution" }>): WorkJob[] {
  const report = item.output?.slice(-8192) ?? "";
  const launched = /^(?:\[backgrounded as |Backgrounded as job )([^\s,;\]]+)/imu.exec(report)?.[1];
  const jobs: WorkJob[] = [];
  const add = (id: string, label?: string) => {
    const job = readJob({
      id,
      label: label ?? item.description,
      type: item.monitor ? "monitor" : "bash",
      status: item.status === "completed" && (launched || label) ? "unknown" : item.status,
    });
    if (job) jobs.push(job);
  };
  if (launched) add(launched);
  const section = report.lastIndexOf("Background jobs from this command:");
  if (section >= 0) {
    for (const match of report.slice(section).matchAll(/^- `proc:\/\/([^`/]+)` — (.+)$/gmu)) {
      add(match[1]!, match[2]!.split(/; (?:deadline|output|no deadline)/u)[0]);
    }
  }
  if (
    !jobs.length &&
    (item.monitor || (item.completionWake && isOrchestrationV2WorkActive(item.status)))
  ) {
    add(item.nativeItemRef?.nativeId ?? item.id);
  }
  return jobs;
}

const snapshots = new WeakMap<Item, WorkJobs | null>();

function snapshot(item: Item): WorkJobs | null {
  if (snapshots.has(item)) return snapshots.get(item)!;
  const wait = item.type === "dynamic_tool" && isWaitTool(item);
  const report = wait && typeof item.output === "string" ? item.output : "";
  const details = wait ? asRecord(item.details) : null;
  const notice = item.type === "system_notice" ? readJob(item.jobCompletion) : null;
  const jobs = wait
    ? waitJobs(item, details, report)
    : notice
      ? [notice]
      : item.type === "command_execution"
        ? commandJobs(item)
        : [];
  if (!wait && !jobs.length) {
    snapshots.set(item, null);
    return null;
  }
  const snapshotAtMs = DateTime.toEpochMillis(item.updatedAt);
  const state: WorkJobs = {
    kind: wait ? "wait" : notice ? "completion" : "background",
    jobs,
    snapshotAtMs,
    live:
      item.status !== "pending" &&
      isOrchestrationV2WorkActive(item.status) &&
      (!jobs.length || jobs.some((job) => job.status === "running")),
    elapsedMs: elapsed(
      item,
      item.completedAt ? DateTime.toEpochMillis(item.completedAt) : snapshotAtMs,
    ),
    interrupted: details?.interrupted === true || report.startsWith("Wait interrupted"),
    empty: report.startsWith("Nothing to wait for"),
    timedOut:
      report.startsWith("No service finished") ||
      (wait &&
        resolveT3McpToolId(item.toolName) === "t3_thread_wait" &&
        threadResult(item.output)?.timedOut === true),
  };
  snapshots.set(item, state);
  return state;
}

interface Fact {
  readonly job: WorkJob;
  readonly at: number;
  readonly priority: number;
}
const indexes = new WeakMap<
  readonly Item[],
  { byId: Map<string, Fact>; reports: Map<string, Fact> }
>();
const key = (item: Item, job: WorkJob) =>
  JSON.stringify([item.threadId, job.type === "thread" ? "thread" : item.providerThreadId, job.id]);

// A projection is immutable. All waits on screen share its index, including waits
// for the same child. At equal timestamps a completion notice wins.
function lifecycle(items: readonly Item[]) {
  const cached = indexes.get(items);
  if (cached) return cached;
  const byId = new Map<string, Fact>();
  const reports = new Map<string, Fact>();
  for (const item of items) {
    if (item.type !== "system_notice" && item.type !== "subagent" && !isWaitTool(item)) continue;
    const at = DateTime.toEpochMillis(item.updatedAt);
    const add = (job: WorkJob, priority: number) => {
      const id = key(item, job);
      const index = priority === 0 ? reports : byId;
      const previous = index.get(id);
      if (!previous || at > previous.at || (at === previous.at && priority >= previous.priority)) {
        index.set(id, { job, at, priority });
      }
    };
    if (item.type === "subagent") {
      for (const id of [item.childThreadId ?? item.remoteChild?.threadId, item.nativeAgentId]) {
        if (!id) continue;
        const job = readJob({
          id,
          type: id === item.nativeAgentId ? "task" : "thread",
          status: item.status,
          label: item.title,
          completionPercent: item.completionPercent,
          durationMs: elapsed(
            item,
            item.completedAt ? DateTime.toEpochMillis(item.completedAt) : at,
          ),
          output: item.result ?? item.progress,
        });
        if (job) add(job, 1);
      }
    } else {
      for (const job of snapshot(item)?.jobs ?? []) {
        if (job.type !== "thread") add(job, item.type === "system_notice" ? 2 : 0);
      }
    }
  }
  const result = { byId, reports };
  indexes.set(items, result);
  return result;
}

// Work can move into the background before the command emits its first report.
// A user's other pending jobs must never appear on this command or wait.
function pendingSnapshot(
  item: Item,
  tasks: readonly OrchestrationV2PendingBackgroundTask[],
): WorkJobs | null {
  const state = snapshot(item);
  if (!tasks.length || !isOrchestrationV2WorkActive(item.status) || item.status === "pending")
    return state;
  const command = item.type === "command_execution";
  if (!command && (state?.kind !== "wait" || state.jobs.length || !state.live)) return state;
  const jobs: WorkJob[] = [];
  const snapshotAtMs = DateTime.toEpochMillis(item.updatedAt);
  for (const task of tasks) {
    if (
      (task.sourceThreadId && task.sourceThreadId !== item.threadId) ||
      (task.runId && task.runId !== item.runId)
    )
      continue;
    const id = task.nativeItemId ?? task.taskId;
    if (command) {
      if (task.kind !== "command" && task.kind !== "monitor") continue;
      if (
        task.itemId
          ? task.itemId !== item.id
          : id !== item.id && id !== item.nativeItemRef?.nativeId
      )
        continue;
    } else if (
      !task.awaited ||
      task.itemId === item.id ||
      id === item.id ||
      id === item.nativeItemRef?.nativeId
    )
      continue;
    const job = readJob({
      id: task.taskId,
      type: task.kind === "command" ? "bash" : task.kind === "subagent" ? "task" : task.kind,
      label: task.description ?? task.command,
      status: "running",
      durationMs: command ? elapsed(item, snapshotAtMs) : null,
      output: command ? item.output : undefined,
    });
    if (job) jobs.push(job);
  }
  if (!jobs.length) return state;
  if (state) return { ...state, jobs };
  return {
    kind: "background",
    jobs,
    live: true,
    snapshotAtMs,
    elapsedMs: elapsed(item, snapshotAtMs),
    interrupted: false,
    empty: false,
    timedOut: false,
  };
}

export function readWorkJobs(
  item: Item,
  items?: readonly Item[],
  pending?: readonly OrchestrationV2PendingBackgroundTask[],
): WorkJobs | null {
  const state = pending?.length ? pendingSnapshot(item, pending) : snapshot(item);
  if (
    !state ||
    !items?.length ||
    !state.jobs.length ||
    state.kind === "completion" ||
    state.interrupted
  )
    return state;
  const index = lifecycle(items);
  const jobs = state.jobs.map((job) => {
    const id = key(item, job);
    const lifecycleFact = index.byId.get(id);
    const report = state.kind === "background" ? index.reports.get(id) : undefined;
    const fact =
      report && (!lifecycleFact || report.at > lifecycleFact.at) ? report : lifecycleFact;
    if (
      !fact ||
      (job.type && fact.job.type && job.type !== fact.job.type) ||
      (fact.at < state.snapshotAtMs && job.type !== "thread" && fact.job.status !== "running") ||
      (job.status !== "unknown" && job.status !== "running")
    )
      return job;
    const update = fact.job;
    // Native durations are anchored to their own snapshot, not the time this wait started.
    const updatedDuration =
      update.status === "running" && update.durationMs !== null
        ? Math.max(0, update.durationMs + state.snapshotAtMs - fact.at)
        : update.durationMs;
    return {
      ...job,
      status: update.status === "unknown" ? job.status : update.status,
      label: job.label ?? update.label,
      type: job.type ?? update.type,
      durationMs: updatedDuration ?? job.durationMs,
      progress: update.progress ?? job.progress,
      output: update.output ?? job.output,
    };
  });
  if (jobs.every((job, index) => job === state.jobs[index])) return state;
  return {
    ...state,
    jobs,
    live:
      isOrchestrationV2WorkActive(item.status) &&
      item.status !== "pending" &&
      jobs.some((job) => job.status === "running"),
  };
}

/** Only read a folded report if the projection lacks its jobs. Never fetch every shell output. */
export function needsWorkReport(item: Item) {
  if (item.type === "command_execution") {
    return (
      item.outputOmitted === true &&
      !item.output &&
      item.status === "completed" &&
      item.exitCode === undefined &&
      (item.completedAt === null || /(?:^|\s)&[ \t]*(?:$|\n)/u.test(item.input))
    );
  }
  return (
    item.type === "dynamic_tool" &&
    item.outputOmitted === true &&
    isWaitTool(item) &&
    !item.details?.jobs?.length &&
    !item.details?.waited?.length &&
    !item.details?.interrupted &&
    typeof item.output !== "string"
  );
}

export function workElapsedMs(work: WorkJobs, nowMs: number, job?: WorkJob) {
  const live = work.live && (!job || job.status === "running");
  const base = job
    ? job.durationMs
    : work.kind === "completion"
      ? work.jobs[0]?.durationMs
      : work.elapsedMs;
  return (base ?? 0) + (live ? Math.max(0, nowMs - work.snapshotAtMs) : 0);
}
