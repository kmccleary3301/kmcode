import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

/**
 * Agent sessions (and the builds and tests they run) are children of the server, so
 * they share its cgroup. When they saturate the disk, every SQLite write the server
 * makes queues behind them: on km-dev 12-05 05:52Z writes waited up to 159 s.
 *
 * With `Delegate=yes` on its systemd unit and `T3CODE_DELEGATED_CGROUP_IO=1`, the
 * server splits the unit's cgroup into a `server` leaf for itself and an `agents`
 * leaf for every process it spawns, and weights disk time between them. Agents keep
 * the full disk when it is idle and yield to the server under contention. The
 * weights take effect only when the device runs the iocost controller (or BFQ).
 */

export const CGROUP_MOUNT = "/sys/fs/cgroup";
export const SERVER_IO_WEIGHT = 1000;
export const AGENT_IO_WEIGHT = 50;
// Children spawn into the server leaf (fork keeps the parent's cgroup) and move on
// the next sweep. A short-lived command can finish before it moves; that is harmless.
const SWEEP_INTERVAL = "2 seconds";

/** The unified (v2) hierarchy path from `/proc/self/cgroup`, or null outside cgroup v2. */
export const unifiedCgroupPath = (procSelfCgroup: string): string | null => {
  for (const line of procSelfCgroup.split("\n")) {
    if (line.startsWith("0::")) return line.slice(3).trim();
  }
  return null;
};

const parsePids = (contents: string): ReadonlyArray<number> =>
  contents
    .split("\n")
    .map((line) => Number.parseInt(line, 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0);

export interface AgentIoIsolationOptions {
  readonly ownPid: number;
  readonly procSelfCgroupPath: string;
}

export const make = Effect.fn("agentIoIsolation.make")(function* (
  options: AgentIoIsolationOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const own = unifiedCgroupPath(yield* fs.readFileString(options.procSelfCgroupPath));
  if (own === null || own === "/") {
    return yield* Effect.logWarning("agent I/O isolation skipped: no cgroup v2 unit to split");
  }
  // A restarted fiber finds the server already in its leaf.
  const unit = own.endsWith("/server") ? own.slice(0, -"/server".length) : own;
  const root = `${CGROUP_MOUNT}${unit}`;
  const serverLeaf = `${root}/server`;
  const agentsLeaf = `${root}/agents`;
  // The process may have exited since its pid was listed.
  const move = (leaf: string, pid: number) =>
    fs.writeFileString(`${leaf}/cgroup.procs`, `${pid}\n`).pipe(Effect.ignore);

  yield* fs.makeDirectory(serverLeaf, { recursive: true });
  yield* fs.makeDirectory(agentsLeaf, { recursive: true });
  // cgroup v2 forbids processes in a cgroup that distributes a controller to its
  // children, so the unit's own cgroup must be emptied before enabling io below it.
  if (unit === own) {
    yield* fs.writeFileString(`${serverLeaf}/cgroup.procs`, `${options.ownPid}\n`);
    for (const pid of parsePids(yield* fs.readFileString(`${root}/cgroup.procs`))) {
      if (pid !== options.ownPid) yield* move(agentsLeaf, pid);
    }
  }
  yield* fs.writeFileString(`${root}/cgroup.subtree_control`, "+io\n");
  yield* fs.writeFileString(`${serverLeaf}/io.weight`, `default ${SERVER_IO_WEIGHT}\n`);
  yield* fs.writeFileString(`${agentsLeaf}/io.weight`, `default ${AGENT_IO_WEIGHT}\n`);
  yield* Effect.logInfo("agent I/O isolation enabled", { cgroup: unit });

  const sweep = Effect.gen(function* () {
    for (const pid of parsePids(yield* fs.readFileString(`${serverLeaf}/cgroup.procs`))) {
      if (pid !== options.ownPid) yield* move(agentsLeaf, pid);
    }
  });
  return yield* sweep.pipe(
    Effect.catch((cause) => Effect.logWarning("agent I/O isolation sweep failed", { cause })),
    Effect.andThen(Effect.sleep(SWEEP_INTERVAL)),
    Effect.forever,
    Effect.forkScoped,
    Effect.asVoid,
  );
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const enabled = yield* Config.Boolean("T3CODE_DELEGATED_CGROUP_IO").pipe(
      Config.withDefault(false),
    );
    if (!enabled || (yield* HostProcessPlatform) !== "linux") return;
    // Isolation protects the server; failing to set it up must not stop it serving.
    yield* make({ ownPid: process.pid, procSelfCgroupPath: "/proc/self/cgroup" }).pipe(
      Effect.catch((cause) => Effect.logWarning("agent I/O isolation unavailable", { cause })),
    );
  }),
);
