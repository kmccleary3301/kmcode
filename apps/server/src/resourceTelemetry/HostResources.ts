// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect has no free-space query.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import type {
  HostPressure,
  HostPressureAgent,
  HostPressureLevel,
  HostPressureSevereSince,
  HostResourcesSnapshot,
  ThreadId,
} from "@t3tools/contracts";
import { CALM_HOST_PRESSURE, HOST_PRESSURE_KINDS } from "@t3tools/contracts";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as Config from "../config.ts";
import * as PortScanner from "../preview/PortScanner.ts";

export class HostResources extends Context.Service<
  HostResources,
  {
    readonly read: Effect.Effect<HostResourcesSnapshot>;
    readonly pressure: Stream.Stream<HostPressure>;
    readonly readPressure: Effect.Effect<HostPressure>;
  }
>()("t3/resourceTelemetry/HostResources") {}

interface CpuCounters {
  readonly idle: number;
  readonly total: number;
  readonly count: number;
}

interface CpuLimit {
  readonly quota: number | null;
  readonly usage: number | null;
}

type CpuReading = CpuCounters &
  CpuLimit & {
    readonly ancestors: ReadonlyMap<string, CpuLimit>;
    readonly at: number;
  };

export interface PressureSample {
  readonly memorySome: number | null;
  readonly memoryFull: number | null;
  readonly memoryScoped: boolean;
  readonly memoryAvailableShare: number | null;
  readonly cpuSome: number | null;
  readonly cpuScoped: boolean;
  readonly ioFull: number | null;
  readonly loadPerCpu: number | null;
  readonly cpuIdle: number | null;
  readonly diskFreeBytes: number | null;
  readonly diskTotalBytes: number | null;
}

export interface PressureLevels {
  readonly memory: HostPressureLevel;
  readonly cpu: HostPressureLevel;
  readonly io: HostPressureLevel;
  readonly disk: HostPressureLevel;
}

export const CALM: PressureLevels = { memory: "none", cpu: "none", io: "none", disk: "none" };

const CGROUP_ROOT = "/sys/fs/cgroup";
const GiB = 1024 ** 3;
const EXIT_RATIO = 0.4;
const SATURATED_CPU_IDLE = 0.1;
const PRESSURE_INTERVAL = "5 seconds";
const CPU_SAMPLE_MAX_AGE_MS = 30_000;
const EPISODE_GAP_MS = 30_000;
const MAX_UNREAD_PRESSURE_SAMPLES = 6;
const DISK_SAMPLE_TIMEOUT = "1 second";

const rank = { none: 0, elevated: 1, severe: 2 } as const;

const HEAVIEST_AGENT_COUNT = 3;

export function roundCores(cores: number): number {
  if (!Number.isFinite(cores) || cores <= 0) return 0;
  return cores < 2 ? Math.max(0.5, Math.round(cores * 2) / 2) : Math.round(cores);
}

export function heaviestAgents(
  agents: ReadonlyArray<HostPressureAgent>,
  by: "memory" | "cpu",
): ReadonlyArray<HostPressureAgent> {
  const size = (agent: HostPressureAgent) =>
    by === "memory" ? agent.memoryBytes : (agent.cpuCores ?? 0);
  return agents
    .filter((agent) => size(agent) > 0)
    .toSorted((left, right) => size(right) - size(left))
    .slice(0, HEAVIEST_AGENT_COUNT)
    .map((agent) => ({
      ...agent,
      memoryBytes: roundCoarsely(agent.memoryBytes),
      cpuCores: agent.cpuCores === null ? null : roundCores(agent.cpuCores),
    }));
}

export interface AgentProcessUsage {
  readonly threadId: ThreadId;
  readonly agent: string;
  readonly memoryBytes: number;
  readonly cpuCores: number | null;
}

export function rankHostPressureAgents(
  processes: ReadonlyArray<AgentProcessUsage>,
  by: "memory" | "cpu",
): ReadonlyArray<HostPressureAgent> {
  const grouped = new Map<
    ThreadId,
    {
      memoryBytes: number;
      cpuCores: number | null;
      agent: string;
      labelSize: number;
    }
  >();
  for (const process of processes) {
    const current = grouped.get(process.threadId);
    const labelSize = by === "memory" ? process.memoryBytes : (process.cpuCores ?? 0);
    const memoryBytes = (current?.memoryBytes ?? 0) + process.memoryBytes;
    const cpuCores =
      current?.cpuCores === null || process.cpuCores === null
        ? (current?.cpuCores ?? process.cpuCores)
        : (current?.cpuCores ?? 0) + process.cpuCores;
    grouped.set(process.threadId, {
      memoryBytes,
      cpuCores,
      agent: current === undefined || labelSize > current.labelSize ? process.agent : current.agent,
      labelSize: Math.max(current?.labelSize ?? 0, labelSize),
    });
  }
  return heaviestAgents(
    [...grouped].map(([threadId, agent]) => ({
      threadId,
      agent: agent.agent,
      memoryBytes: agent.memoryBytes,
      cpuCores: agent.cpuCores,
    })),
    by,
  );
}

export interface LinuxProcessStat {
  readonly pid: number;
  readonly parentPid: number;
  readonly cpuTicks: number;
  readonly startTimeTicks: number;
}

export function parseLinuxProcessStat(text: string): LinuxProcessStat | null {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 1 || close <= open) return null;
  const pid = Number(text.slice(0, open).trim());
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const parentPid = Number(fields[1]);
  const userTicks = Number(fields[11]);
  const systemTicks = Number(fields[12]);
  const startTimeTicks = Number(fields[19]);
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    !Number.isSafeInteger(parentPid) ||
    parentPid < 0 ||
    !Number.isSafeInteger(userTicks) ||
    userTicks < 0 ||
    !Number.isSafeInteger(systemTicks) ||
    systemTicks < 0 ||
    !Number.isSafeInteger(startTimeTicks) ||
    startTimeTicks < 0
  ) {
    return null;
  }
  return { pid, parentPid, cpuTicks: userTicks + systemTicks, startTimeTicks };
}

export function parseLinuxResidentBytes(status: string): number | null {
  const value = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status)?.[1];
  if (value === undefined) return null;
  const kibibytes = Number(value);
  return Number.isSafeInteger(kibibytes) && kibibytes >= 0 ? kibibytes * 1024 : null;
}
export function parseUnifiedCgroupPath(contents: string): string | null {
  const path = /^0::(\/[^\r\n]*)$/m.exec(contents)?.[1];
  if (path === undefined || path.includes("\0") || path.split("/").some((part) => part === "..")) {
    return null;
  }
  return path;
}

export function parseCgroupMemoryCurrent(contents: string): number | null {
  const valueText = contents.trim();
  if (!/^\d+$/.test(valueText)) return null;
  const value = Number(valueText);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function parseCgroupCpuUsageUsec(contents: string): number | null {
  const value = /^usage_usec (\d+)$/m.exec(contents)?.[1];
  if (value === undefined) return null;
  const usage = Number(value);
  return Number.isSafeInteger(usage) && usage >= 0 ? usage : null;
}
export interface LinuxSystemCpuCounters {
  readonly total: number;
  readonly count: number;
}

export function parseLinuxSystemCpu(stat: string): LinuxSystemCpuCounters | null {
  let total = 0;
  let count = 0;
  for (const [, raw] of stat.matchAll(/^cpu\d+\s+(.+)$/gm)) {
    const fields = (raw ?? "").trim().split(/\s+/).map(Number);
    if (
      fields.length < 4 ||
      fields.slice(0, 8).some((field) => !Number.isSafeInteger(field) || field < 0)
    ) {
      continue;
    }
    total += fields.slice(0, 8).reduce((sum, field) => sum + field, 0);
    count++;
  }
  return count > 0 ? { total, count } : null;
}

export function parseDarwinAgentProcessTable(
  output: string,
  owners: ReadonlyMap<number, ThreadId>,
): ReadonlyArray<AgentProcessUsage> {
  const processes: AgentProcessUsage[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+\d+\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line);
    if (match === null) continue;
    const pid = Number(match[1]);
    const threadId = owners.get(pid);
    const cpuPercent = Number(match[2]);
    const residentKibibytes = Number(match[3]);
    if (
      threadId === undefined ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      !Number.isFinite(cpuPercent) ||
      !Number.isSafeInteger(residentKibibytes) ||
      residentKibibytes < 0
    ) {
      continue;
    }
    const command = match[4]?.trim().split(/\s+/)[0] ?? "process";
    const agent = command.split(/[\\/]/).at(-1) || "process";
    processes.push({
      threadId,
      agent,
      memoryBytes: residentKibibytes * 1024,
      cpuCores: Math.max(0, cpuPercent / 100),
    });
  }
  return processes;
}

function parseCpuList(list: string): ReadonlySet<number> | null {
  const cpus = new Set<number>();
  for (const range of list.split(",")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(range.trim());
    if (!match) return null;
    for (let cpu = Number(match[1]); cpu <= Number(match[2] ?? match[1]); cpu++) cpus.add(cpu);
  }
  return cpus;
}

function pinnedCpu(stat: string, allowed: ReadonlySet<number>): CpuCounters | null {
  const cpu: { idle: number; total: number; count: number } = { idle: 0, total: 0, count: 0 };
  for (const [, id, fields] of stat.matchAll(/^cpu(\d+) (.+)$/gm)) {
    if (!allowed.has(Number(id))) continue;
    const counters = (fields ?? "").trim().split(/\s+/).map(Number);
    const at = (index: number) => counters[index] ?? 0;
    const idle = at(3) + at(4);
    cpu.idle += idle;
    cpu.total += idle + at(0) + at(1) + at(2) + at(5) + at(6) + at(7);
    cpu.count++;
  }
  return cpu.count > 0 ? cpu : null;
}

function readCpu(): CpuCounters {
  const cpus = NodeOS.cpus();
  const cpu = cpus.reduce(
    (sum, { times }) => ({
      idle: sum.idle + times.idle,
      total: sum.total + times.user + times.nice + times.sys + times.idle + times.irq,
    }),
    { idle: 0, total: 0 },
  );
  return { ...cpu, count: cpus.length };
}

function parseCgroupNumber(text: string, pattern: RegExp): number | null {
  const value = pattern.exec(text)?.[1];
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function cgroupPaths(cgroup: string): ReadonlyArray<string> {
  const paths: string[] = [];
  for (
    let path = cgroup;
    path.startsWith(CGROUP_ROOT);
    path = path.slice(0, path.lastIndexOf("/"))
  ) {
    paths.push(path);
    if (path === CGROUP_ROOT) break;
  }
  return paths;
}

/**
 * When delegated cgroup I/O isolation splits a systemd unit into sibling `server` and `agents`
 * leaves, a `memory.max` on `<unit>/server` caps only the server process while agents use the
 * shared `<unit>` (and host) capacity beside it. Start from `<unit>` in that hierarchy so
 * server-only caps do not shrink reported host/agent memory capacity.
 */
export function capacityCgroupPaths(
  serverCgroup: string,
  hasSiblingAgentsLeaf: boolean,
): ReadonlyArray<string> {
  const start =
    hasSiblingAgentsLeaf && serverCgroup.endsWith("/server")
      ? serverCgroup.slice(0, -"/server".length)
      : serverCgroup;
  return cgroupPaths(start);
}

function cpuIdleBetween(before: CpuReading | null, after: CpuReading | null): number | null {
  if (
    before === null ||
    after === null ||
    after.at - before.at > CPU_SAMPLE_MAX_AGE_MS ||
    before.count !== after.count ||
    after.total <= before.total ||
    after.idle < before.idle
  ) {
    return null;
  }
  const elapsedMicros = (after.at - before.at) * 1000;
  const idleUnder = (earlier: CpuLimit | undefined, limit: CpuLimit) =>
    limit.quota === null ||
    limit.usage === null ||
    earlier === undefined ||
    earlier.usage === null ||
    elapsedMicros <= 0
      ? 1
      : 1 - (limit.usage - earlier.usage) / elapsedMicros / Math.min(limit.quota, after.count);
  return Math.max(
    0,
    Math.min(
      (after.idle - before.idle) / (after.total - before.total),
      idleUnder(before, after),
      ...Array.from(after.ancestors, ([path, limit]) =>
        idleUnder(before.ancestors.get(path), limit),
      ),
    ),
  );
}

/** A PSI file's `some` or `full` average over 10 or 60 seconds, in percent. */
export function psiAverage(
  text: string,
  kind: "some" | "full",
  window: "avg10" | "avg60",
): number | null {
  const value = new RegExp(`^${kind} .*\\b${window}=(\\d+(?:\\.\\d+)?)`, "m").exec(text)?.[1];
  return value === undefined ? null : Number(value);
}

function grade(
  previous: HostPressureLevel,
  value: number | null,
  elevated: number,
  severe: number,
): HostPressureLevel {
  if (value === null) return "none";
  const holds = (level: HostPressureLevel, threshold: number) =>
    value >= (rank[previous] >= rank[level] ? threshold * EXIT_RATIO : threshold);
  if (holds("severe", severe)) return "severe";
  return holds("elevated", elevated) ? "elevated" : "none";
}

const cpuPsiLevel = (previous: HostPressureLevel, cpuSome: number) =>
  grade(previous, cpuSome, 25, 60);

function whileCpusBusy(
  previous: HostPressureLevel,
  level: HostPressureLevel,
  idle: number,
): HostPressureLevel {
  const busy = (at: HostPressureLevel) =>
    idle < (rank[previous] >= rank[at] ? SATURATED_CPU_IDLE / EXIT_RATIO : SATURATED_CPU_IDLE);
  if (level === "severe" && busy("severe")) return "severe";
  return level !== "none" && busy("elevated") ? "elevated" : "none";
}

function diskLevel(previous: HostPressureLevel, free: number, total: number): HostPressureLevel {
  const below = (level: HostPressureLevel, limit: number) =>
    free < (rank[previous] >= rank[level] ? limit * 1.25 : limit);
  if (below("severe", Math.min(5 * GiB, total * 0.05))) return "severe";
  return below("elevated", Math.min(20 * GiB, total * 0.15)) ? "elevated" : "none";
}

function worstLevel(left: HostPressureLevel, right: HostPressureLevel): HostPressureLevel {
  return rank[right] > rank[left] ? right : left;
}

function memoryAvailabilityLevel(
  previous: HostPressureLevel,
  availableShare: number | null,
): HostPressureLevel {
  if (availableShare === null) return "none";
  if (availableShare < (previous === "severe" ? 0.075 : 0.05)) return "severe";
  if (availableShare < (previous === "elevated" ? 0.125 : 0.1)) return "elevated";
  return "none";
}

export function nextPressureLevels(
  previous: PressureLevels,
  sample: PressureSample,
): PressureLevels {
  const memoryShare = sample.memoryAvailableShare;
  const hostMemoryCounts = sample.memoryScoped || memoryShare === null || memoryShare < 0.1;
  const memoryRead =
    sample.memorySome !== null || sample.memoryFull !== null || memoryShare !== null;
  const memory = !memoryRead
    ? previous.memory
    : hostMemoryCounts
      ? [
          grade(previous.memory, sample.memoryFull, 2, 10),
          grade(previous.memory, sample.memorySome, 10, Number.POSITIVE_INFINITY),
          memoryAvailabilityLevel(previous.memory, memoryShare),
        ].reduce(worstLevel, "none")
      : "none";
  const cpu =
    sample.cpuSome !== null
      ? sample.cpuScoped
        ? cpuPsiLevel(previous.cpu, sample.cpuSome)
        : sample.cpuIdle === null
          ? "none"
          : whileCpusBusy(previous.cpu, cpuPsiLevel(previous.cpu, sample.cpuSome), sample.cpuIdle)
      : sample.loadPerCpu !== null && sample.cpuIdle !== null
        ? whileCpusBusy(
            previous.cpu,
            grade(previous.cpu, sample.loadPerCpu, 1.5, 3),
            sample.cpuIdle,
          )
        : previous.cpu;
  const io = sample.ioFull === null ? previous.io : grade(previous.io, sample.ioFull, 10, 30);
  const disk =
    sample.diskFreeBytes === null || sample.diskTotalBytes === null
      ? previous.disk
      : diskLevel(previous.disk, sample.diskFreeBytes, sample.diskTotalBytes);
  return { memory, cpu, io, disk };
}

/** Round coarsely before exposing a disk's free-space reading to clients. */
export function roundCoarsely(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const step = 2 ** Math.max(20, Math.floor(Math.log2(bytes)) - 3);
  return Math.ceil(bytes / step) * step;
}

function darwinAvailableMemory(output: string): number | null {
  const pageSize = /page size of (\d+) bytes/.exec(output)?.[1];
  const free = /^Pages free:\s+(\d+)\./m.exec(output)?.[1];
  const inactive = /^Pages inactive:\s+(\d+)\./m.exec(output)?.[1];
  const speculative = /^Pages speculative:\s+(\d+)\./m.exec(output)?.[1];
  if (!pageSize || !free || !inactive || !speculative) return null;
  const available = (Number(free) + Number(inactive) + Number(speculative)) * Number(pageSize);
  return Number.isSafeInteger(available) && Number(pageSize) > 0 ? available : null;
}

const make = Effect.fn("makeHostResources")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcessPlatform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const portDiscovery = yield* Effect.serviceOption(PortScanner.PortDiscovery);
  const config = yield* Config.ServerConfig;
  const levels = yield* Ref.make(CALM);
  const severeSince = yield* Ref.make<HostPressureSevereSince>({});
  const lastSampledAt = yield* Ref.make<number | null>(null);
  const unreadSamples = yield* Ref.make({ memory: 0, cpu: 0, io: 0, disk: 0 });
  const lastHostCpu = yield* Ref.make<CpuReading | null>(null);
  const lastAgentCpu = yield* Ref.make<{
    at: number;
    systemTotal: number;
    systemCount: number;
    processes: ReadonlyMap<number, { startTimeTicks: number; cpuTicks: number }>;
    cgroups: ReadonlyMap<string, number>;
  } | null>(null);

  const readFile = (path: string) => fs.readFileString(path).pipe(Effect.orElseSucceed(() => ""));
  const sampleAgentUsage = Effect.fnUntraced(function* (by: "cpu" | "memory") {
    if (portDiscovery._tag === "None") {
      yield* Ref.set(lastAgentCpu, null);
      return [];
    }
    const owners = yield* portDiscovery.value.trackedProcessOwners();
    if (owners.length === 0) {
      yield* Ref.set(lastAgentCpu, null);
      return [];
    }
    const ownerByPid = new Map(owners.map(({ pid, threadId }) => [pid, threadId] as const));

    if (platform === "linux") {
      const system = parseLinuxSystemCpu(yield* readFile("/proc/stat"));
      const serverCgroupPath = parseUnifiedCgroupPath(yield* readFile("/proc/self/cgroup"));
      const sampledAt = yield* Clock.currentTimeMillis;
      const previous = yield* Ref.get(lastAgentCpu);
      const elapsedMs =
        previous !== null &&
        sampledAt > previous.at &&
        sampledAt - previous.at <= CPU_SAMPLE_MAX_AGE_MS
          ? sampledAt - previous.at
          : null;
      const systemTicksPerCore =
        system !== null &&
        previous !== null &&
        elapsedMs !== null &&
        system.total > previous.systemTotal
          ? (system.total - previous.systemTotal) / ((system.count + previous.systemCount) / 2)
          : null;
      const currentProcesses = new Map<number, { startTimeTicks: number; cpuTicks: number }>();
      const sampled = yield* Effect.forEach(
        owners,
        ({ pid, threadId }) =>
          Effect.gen(function* () {
            const stat = parseLinuxProcessStat(yield* readFile(`/proc/${pid}/stat`));
            if (stat === null || stat.pid !== pid) return null;
            const [status, command, cgroupContents] = yield* Effect.all([
              readFile(`/proc/${pid}/status`),
              readFile(`/proc/${pid}/comm`),
              readFile(`/proc/${pid}/cgroup`),
            ]);
            currentProcesses.set(pid, {
              startTimeTicks: stat.startTimeTicks,
              cpuTicks: stat.cpuTicks,
            });
            const prior = previous?.processes.get(pid);
            return {
              threadId,
              pid,
              cgroupPath: parseUnifiedCgroupPath(cgroupContents),
              agent: command.trim() || "process",
              memoryBytes: parseLinuxResidentBytes(status) ?? 0,
              cpuCores:
                systemTicksPerCore !== null &&
                prior !== undefined &&
                prior.startTimeTicks === stat.startTimeTicks &&
                stat.cpuTicks >= prior.cpuTicks
                  ? (stat.cpuTicks - prior.cpuTicks) / systemTicksPerCore
                  : null,
            };
          }),
        { concurrency: 16 },
      );
      const pathOwners = new Map<string, Set<ThreadId>>();
      for (const process of sampled) {
        if (process === null || process.cgroupPath === null) continue;
        const threadIds = pathOwners.get(process.cgroupPath) ?? new Set<ThreadId>();
        threadIds.add(process.threadId);
        pathOwners.set(process.cgroupPath, threadIds);
      }
      const eligiblePaths = [...pathOwners]
        .filter(
          ([path, threadIds]) => threadIds.size === 1 && path !== "/" && path !== serverCgroupPath,
        )
        .map(([path]) => path)
        .filter(
          (path, _, paths) =>
            !paths.some((ancestor) => path !== ancestor && path.startsWith(`${ancestor}/`)),
        );
      const threadByCgroup = new Map(
        eligiblePaths.map((path) => [path, pathOwners.get(path)!.values().next().value!] as const),
      );
      const cgroupStats = yield* Effect.forEach(
        eligiblePaths,
        (path) =>
          Effect.gen(function* () {
            const directory = `/sys/fs/cgroup${path === "/" ? "" : path}`;
            const [memoryContents, cpuContents] = yield* Effect.all([
              readFile(`${directory}/memory.current`),
              readFile(`${directory}/cpu.stat`),
            ]);
            return {
              path,
              memoryBytes: parseCgroupMemoryCurrent(memoryContents),
              usageUsec: parseCgroupCpuUsageUsec(cpuContents),
            };
          }),
        { concurrency: 16 },
      );
      const currentCgroups = new Map<string, number>();
      const cgroupByThread = new Map<
        ThreadId,
        { memoryBytes: number; hasMemory: boolean; cpuCores: number; hasCpu: boolean }
      >();
      for (const cgroup of cgroupStats) {
        const threadId = threadByCgroup.get(cgroup.path);
        if (threadId === undefined) continue;
        const usage = cgroup.usageUsec;
        if (usage !== null) currentCgroups.set(cgroup.path, usage);
        const priorUsage = previous?.cgroups.get(cgroup.path);
        const cpuCores =
          usage !== null && elapsedMs !== null && priorUsage !== undefined && usage >= priorUsage
            ? (usage - priorUsage) / (elapsedMs * 1000)
            : null;
        const current = cgroupByThread.get(threadId) ?? {
          memoryBytes: 0,
          hasMemory: false,
          cpuCores: 0,
          hasCpu: false,
        };
        if (cgroup.memoryBytes !== null) {
          current.memoryBytes += cgroup.memoryBytes;
          current.hasMemory = true;
        }
        if (cpuCores !== null) {
          current.cpuCores += cpuCores;
          current.hasCpu = true;
        }
        cgroupByThread.set(threadId, current);
      }

      const fallbackByThread = new Map<
        ThreadId,
        { memoryBytes: number; cpuCores: number | null; agent: string; labelSize: number }
      >();
      for (const process of sampled) {
        if (process === null) continue;
        const current = fallbackByThread.get(process.threadId);
        const labelSize = by === "memory" ? process.memoryBytes : (process.cpuCores ?? 0);
        fallbackByThread.set(process.threadId, {
          memoryBytes: (current?.memoryBytes ?? 0) + process.memoryBytes,
          cpuCores:
            current?.cpuCores === null || process.cpuCores === null
              ? (current?.cpuCores ?? process.cpuCores)
              : (current?.cpuCores ?? 0) + process.cpuCores,
          agent:
            current === undefined || labelSize > current.labelSize ? process.agent : current.agent,
          labelSize: Math.max(current?.labelSize ?? 0, labelSize),
        });
      }
      const threadIds = new Set([...fallbackByThread.keys(), ...cgroupByThread.keys()]);
      const processes: AgentProcessUsage[] = [];
      for (const threadId of threadIds) {
        const fallback = fallbackByThread.get(threadId);
        const cgroup = cgroupByThread.get(threadId);
        processes.push({
          threadId,
          agent: fallback?.agent ?? "process",
          memoryBytes: cgroup?.hasMemory ? cgroup.memoryBytes : (fallback?.memoryBytes ?? 0),
          cpuCores: cgroup?.hasCpu ? cgroup.cpuCores : (fallback?.cpuCores ?? null),
        });
      }
      yield* Ref.set(
        lastAgentCpu,
        system === null
          ? null
          : {
              at: sampledAt,
              systemTotal: system.total,
              systemCount: system.count,
              processes: currentProcesses,
              cgroups: currentCgroups,
            },
      );
      return rankHostPressureAgents(processes, by);
    }

    if (platform !== "darwin") return [];
    const pids = owners.map(({ pid }) => pid);
    const chunks: number[][] = [];
    for (let offset = 0; offset < pids.length; offset += 128) {
      chunks.push(pids.slice(offset, offset + 128));
    }
    const tables = yield* Effect.forEach(
      chunks,
      (batch) =>
        spawner
          .string(
            ChildProcess.make(
              "/bin/ps",
              ["-o", "pid=,ppid=,%cpu=,rss=,comm=", "-p", batch.join(",")],
              { stdin: "ignore", stderr: "ignore" },
            ),
          )
          .pipe(
            Effect.timeout("5 seconds"),
            Effect.orElseSucceed(() => ""),
          ),
      { concurrency: 2 },
    );
    return rankHostPressureAgents(parseDarwinAgentProcessTable(tables.join("\n"), ownerByPid), by);
  });

  const serverCgroup = Effect.gen(function* () {
    if (platform !== "linux") return null;
    const path = /^0::(\/.*)$/m.exec(yield* readFile("/proc/self/cgroup"))?.[1];
    return path === undefined ? null : `${CGROUP_ROOT}${path.replace(/\/$/, "")}`;
  });

  const hasSiblingAgentsLeaf = Effect.fnUntraced(function* (cgroup: string | null) {
    if (cgroup === null || !cgroup.endsWith("/server")) return false;
    const siblingAgents = `${cgroup.slice(0, -"/server".length)}/agents`;
    return yield* fs.exists(siblingAgents).pipe(Effect.orElseSucceed(() => false));
  });

  const readCpuLimit = Effect.fnUntraced(function* (cgroup: string | null) {
    if (cgroup === null) return { quota: null, usage: null } satisfies CpuLimit;
    const cpuMax = /^(\d+) (\d+)$/.exec((yield* readFile(`${cgroup}/cpu.max`)).trim());
    const quota =
      cpuMax === null || Number(cpuMax[2]) === 0 ? null : Number(cpuMax[1]) / Number(cpuMax[2]);
    return {
      quota: quota !== null && Number.isFinite(quota) ? quota : null,
      usage: parseCgroupNumber(yield* readFile(`${cgroup}/cpu.stat`), /^usage_usec (\d+)$/m),
    } satisfies CpuLimit;
  });

  const readServerCpu = Effect.fnUntraced(function* (
    cgroup: string | null,
    includeAncestors = false,
  ) {
    const allowedCpus =
      platform === "linux"
        ? parseCpuList(
            /^Cpus_allowed_list:\s*(\S+)$/m.exec(yield* readFile("/proc/self/status"))?.[1] ?? "",
          )
        : null;
    const cpu =
      (allowedCpus ? pinnedCpu(yield* readFile("/proc/stat"), allowedCpus) : null) ?? readCpu();
    const ancestors = new Map<string, CpuLimit>();
    if (cgroup !== null && includeAncestors) {
      for (const parent of cgroupPaths(cgroup).slice(1)) {
        const limit = yield* readCpuLimit(parent);
        if (limit.quota !== null) ancestors.set(parent, limit);
      }
    }
    return {
      ...cpu,
      ...(yield* readCpuLimit(cgroup)),
      ancestors,
      at: yield* Clock.currentTimeMillis,
    } satisfies CpuReading;
  });

  const pendingStatfs = new Set<string>();
  const readDiskSpace = (directory: string) =>
    Effect.promise(() => {
      if (pendingStatfs.has(directory)) return Promise.resolve(null);
      pendingStatfs.add(directory);
      return NodeFSP.statfs(directory)
        .catch(() => null)
        .finally(() => pendingStatfs.delete(directory));
    }).pipe(
      Effect.timeoutOption(DISK_SAMPLE_TIMEOUT),
      Effect.map((stats) =>
        stats._tag === "Some" && stats.value !== null
          ? {
              free: stats.value.bavail * stats.value.bsize,
              total: stats.value.blocks * stats.value.bsize,
            }
          : null,
      ),
    );

  const diskSpace = Effect.gen(function* () {
    const previous = (yield* Ref.get(levels)).disk;
    const volumes = yield* Effect.forEach(
      [...new Set([config.baseDir, config.worktreesDir])],
      readDiskSpace,
      { concurrency: "unbounded" },
    );
    const pressureRank = (volume: { free: number; total: number }) =>
      rank[diskLevel(previous, volume.free, volume.total)];
    return volumes.reduce<{ free: number; total: number } | null>(
      (chosen, volume) =>
        volume !== null &&
        (chosen === null ||
          pressureRank(volume) > pressureRank(chosen) ||
          (pressureRank(volume) === pressureRank(chosen) && volume.free < chosen.free))
          ? volume
          : chosen,
      null,
    );
  });

  const sample = Effect.fnUntraced(function* () {
    const cgroup = yield* serverCgroup;
    const before = yield* readServerCpu(cgroup);
    yield* Effect.sleep("200 millis");
    const after = yield* readServerCpu(cgroup);
    const elapsedMicros = (after.at - before.at) * 1000;
    const totalDelta = after.total - before.total;
    const idleDelta = after.idle - before.idle;
    const hostUtilization =
      before.count === after.count && totalDelta > 0 && idleDelta >= 0
        ? Math.min(1, Math.max(0, 1 - idleDelta / totalDelta))
        : null;
    let cpuCount = after.count;
    let cpuUtilization = hostUtilization;
    const limits: Array<{
      readonly path: string | null;
      readonly quota: number;
      readonly usage: number | null;
    }> = [];
    if (after.quota !== null) {
      limits.push({ path: null, quota: after.quota, usage: after.usage });
    }
    for (const [path, limit] of after.ancestors) {
      if (limit.quota !== null) limits.push({ path, quota: limit.quota, usage: limit.usage });
    }
    const effectiveLimit = limits.reduce<(typeof limits)[number] | null>(
      (current, limit) => (current === null || limit.quota < current.quota ? limit : current),
      null,
    );
    if (effectiveLimit !== null) {
      const capacity = Math.min(effectiveLimit.quota, after.count);
      cpuCount = Math.max(1, Math.floor(capacity));
      const previousUsage =
        effectiveLimit.path === null
          ? before.usage
          : (before.ancestors.get(effectiveLimit.path)?.usage ?? null);
      const cgroupIdle =
        effectiveLimit.usage !== null && previousUsage !== null && elapsedMicros > 0
          ? capacity - (effectiveLimit.usage - previousUsage) / elapsedMicros
          : null;
      const hostIdle = hostUtilization === null ? null : after.count * (1 - hostUtilization);
      const idle =
        cgroupIdle === null || hostIdle === null
          ? (cgroupIdle ?? hostIdle)
          : Math.min(cgroupIdle, hostIdle);
      cpuUtilization = idle === null ? null : Math.min(1, Math.max(0, 1 - idle / capacity));
    }

    let totalMemoryBytes = NodeOS.totalmem();
    let availableMemoryBytes = NodeOS.freemem();
    if (platform === "linux") {
      const meminfo = yield* readFile("/proc/meminfo");
      const total = /^MemTotal:\s+(\d+)\s+kB$/m.exec(meminfo)?.[1];
      const available = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo)?.[1];
      if (total) totalMemoryBytes = Number(total) * 1024;
      if (available) availableMemoryBytes = Number(available) * 1024;
    } else if (platform === "darwin") {
      const output = yield* spawner
        .string(ChildProcess.make("/usr/bin/vm_stat", [], { stdin: "ignore", stderr: "ignore" }))
        .pipe(
          Effect.timeout("1 second"),
          Effect.orElseSucceed(() => ""),
        );
      availableMemoryBytes = darwinAvailableMemory(output) ?? availableMemoryBytes;
    }

    if (cgroup !== null) {
      const siblingAgents = yield* hasSiblingAgentsLeaf(cgroup);
      for (const path of capacityCgroupPaths(cgroup, siblingAgents)) {
        const memoryMax = parseCgroupNumber(yield* readFile(`${path}/memory.max`), /^(\d+)$/m);
        const memoryCurrent = parseCgroupNumber(
          yield* readFile(`${path}/memory.current`),
          /^(\d+)$/m,
        );
        if (memoryMax === null || memoryCurrent === null) continue;
        const stat = yield* readFile(`${path}/memory.stat`);
        const reclaimable = parseCgroupNumber(stat, /^inactive_file (\d+)$/m) ?? 0;
        totalMemoryBytes = Math.min(totalMemoryBytes, memoryMax);
        availableMemoryBytes = Math.min(
          availableMemoryBytes,
          memoryMax - Math.max(0, memoryCurrent - reclaimable),
        );
      }
    }
    const disk = yield* diskSpace;
    return {
      sampledAt: DateTime.toEpochMillis(yield* DateTime.now),
      cpuUtilization,
      cpuCount,
      availableMemoryBytes: Math.min(totalMemoryBytes, Math.max(0, availableMemoryBytes)),
      totalMemoryBytes,
      diskFreeBytes: disk?.free ?? null,
      diskTotalBytes: disk?.total ?? null,
    } satisfies HostResourcesSnapshot;
  });

  const cache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "host") => sample(),
    timeToLive: "5 seconds",
  });

  const samplePressure = Effect.fnUntraced(function* () {
    const linux = platform === "linux";
    const cgroup = yield* serverCgroup;
    const siblingAgents = yield* hasSiblingAgentsLeaf(cgroup);
    const pressureCgroup =
      cgroup !== null && siblingAgents && cgroup.endsWith("/server")
        ? cgroup.slice(0, -"/server".length)
        : cgroup;
    const localMemory =
      pressureCgroup === null ? "" : yield* readFile(`${pressureCgroup}/memory.pressure`);
    const localCpu =
      pressureCgroup === null ? "" : yield* readFile(`${pressureCgroup}/cpu.pressure`);
    const localIo =
      pressureCgroup === null ? "" : yield* readFile(`${pressureCgroup}/io.pressure`);
    const memoryPsi = localMemory || (linux ? yield* readFile("/proc/pressure/memory") : "");
    const cpuPsi = localCpu || (linux ? yield* readFile("/proc/pressure/cpu") : "");
    const ioPsi = localIo || (linux ? yield* readFile("/proc/pressure/io") : "");
    const snapshot = yield* Cache.get(cache, "host");

    let cpu = yield* readServerCpu(cgroup, true);
    let cpuIdle: number | null;
    const previousCpu = yield* Ref.get(lastHostCpu);
    if (previousCpu === null || cpu.at - previousCpu.at > CPU_SAMPLE_MAX_AGE_MS) {
      const earlier = cpu;
      yield* Effect.sleep("200 millis");
      cpu = yield* readServerCpu(cgroup, true);
      cpuIdle = cpuIdleBetween(earlier, cpu);
    } else {
      cpuIdle = cpuIdleBetween(previousCpu, cpu);
    }
    yield* Ref.set(lastHostCpu, cpu);

    const memorySome = psiAverage(memoryPsi, "some", "avg10");
    const memoryFull = psiAverage(memoryPsi, "full", "avg10");
    const cpuSome = psiAverage(cpuPsi, "some", "avg60");
    const diskFreeBytes = snapshot.diskFreeBytes ?? null;
    const diskTotalBytes = snapshot.diskTotalBytes ?? null;
    const sample: PressureSample = {
      memorySome,
      memoryFull,
      memoryScoped: localMemory.length > 0,
      memoryAvailableShare:
        snapshot.totalMemoryBytes > 0
          ? snapshot.availableMemoryBytes / snapshot.totalMemoryBytes
          : null,
      cpuSome,
      cpuScoped: localCpu.length > 0,
      ioFull: psiAverage(ioPsi, "full", "avg60"),
      loadPerCpu:
        cpuSome === null && platform !== "win32"
          ? NodeOS.loadavg()[0]! / Math.max(1, NodeOS.availableParallelism())
          : null,
      cpuIdle,
      diskFreeBytes,
      diskTotalBytes,
    };
    const unread = yield* Ref.updateAndGet(unreadSamples, (counts) => ({
      memory:
        sample.memorySome === null &&
        sample.memoryFull === null &&
        sample.memoryAvailableShare === null
          ? counts.memory + 1
          : 0,
      cpu:
        sample.cpuSome === null && (sample.loadPerCpu === null || sample.cpuIdle === null)
          ? counts.cpu + 1
          : 0,
      io: sample.ioFull === null ? counts.io + 1 : 0,
      disk: diskFreeBytes === null || diskTotalBytes === null ? counts.disk + 1 : 0,
    }));
    const graded = nextPressureLevels(yield* Ref.get(levels), sample);
    const next = {
      memory: unread.memory >= MAX_UNREAD_PRESSURE_SAMPLES ? "none" : graded.memory,
      cpu: unread.cpu >= MAX_UNREAD_PRESSURE_SAMPLES ? "none" : graded.cpu,
      io: unread.io >= MAX_UNREAD_PRESSURE_SAMPLES ? "none" : graded.io,
      disk: unread.disk >= MAX_UNREAD_PRESSURE_SAMPLES ? "none" : graded.disk,
    } satisfies PressureLevels;
    yield* Ref.set(levels, next);
    const now = yield* Clock.currentTimeMillis;
    const sampledBefore = yield* Ref.getAndSet(lastSampledAt, now);
    const unwatched = sampledBefore === null || now - sampledBefore > EPISODE_GAP_MS;
    const since = yield* Ref.updateAndGet(severeSince, (previous) =>
      Object.fromEntries(
        HOST_PRESSURE_KINDS.flatMap((kind) =>
          next[kind] === "severe"
            ? [[kind, (unwatched ? undefined : previous[kind]) ?? now] as const]
            : [],
        ),
      ),
    );
    const severeBy =
      next.cpu === "severe" && rank[next.cpu] >= rank[next.memory]
        ? "cpu"
        : next.memory === "severe"
          ? "memory"
          : null;
    const heaviestAgents = severeBy === null ? [] : yield* sampleAgentUsage(severeBy);
    return {
      ...next,
      diskFreeBytes: next.disk === "none" ? null : diskFreeBytes,
      heaviestAgents,
      severeSince: since,
    } satisfies HostPressure;
  });

  const pressure = yield* Stream.fromEffectSchedule(
    samplePressure(),
    Schedule.spaced(PRESSURE_INTERVAL),
  ).pipe(
    Stream.changesWith((previous, next) => JSON.stringify(previous) === JSON.stringify(next)),
    Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }),
  );
  const readPressure = Stream.runHead(pressure).pipe(
    Effect.map((latest) => (latest._tag === "Some" ? latest.value : CALM_HOST_PRESSURE)),
  );
  return HostResources.of({ read: Cache.get(cache, "host"), pressure, readPressure });
});

export const layer = Layer.effect(HostResources, make());
