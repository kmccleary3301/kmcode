import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";

import * as AgentIoIsolation from "./agentIoIsolation.ts";

const unit = "/user.slice/user-1000.slice/user@1000.service/app.slice/km-code.service";
const root = `${AgentIoIsolation.CGROUP_MOUNT}${unit}`;

it.effect("moves the server and its children into weighted leaves, then keeps sweeping", () =>
  Effect.gen(function* () {
    const files = new Map<string, string>([
      ["/proc/self/cgroup", `0::${unit}\n`],
      // The server and an omp session it already spawned.
      [`${root}/cgroup.procs`, "100\n200\n"],
      [`${root}/server/cgroup.procs`, ""],
    ]);
    const writes: Array<readonly [string, string]> = [];
    const fileSystem = FileSystem.layerNoop({
      readFileString: (path) => Effect.succeed(files.get(path) ?? ""),
      writeFileString: (path, contents) =>
        Effect.sync(() => {
          writes.push([path, contents]);
        }),
      makeDirectory: () => Effect.void,
    });

    yield* AgentIoIsolation.make({ ownPid: 100, procSelfCgroupPath: "/proc/self/cgroup" }).pipe(
      Effect.provide(fileSystem),
    );
    assert.deepEqual(writes, [
      [`${root}/server/cgroup.procs`, "100\n"],
      [`${root}/agents/cgroup.procs`, "200\n"],
      [`${root}/cgroup.subtree_control`, "+io\n"],
      [`${root}/server/io.weight`, `default ${AgentIoIsolation.SERVER_IO_WEIGHT}\n`],
      [`${root}/agents/io.weight`, `default ${AgentIoIsolation.AGENT_IO_WEIGHT}\n`],
    ]);

    // A session spawned later starts in the server's leaf and moves on the next sweep.
    files.set(`${root}/server/cgroup.procs`, "100\n300\n");
    yield* TestClock.adjust("2 seconds");
    const moved = writes.slice(5);
    assert.isAbove(moved.length, 0);
    assert.isTrue(
      moved.every((write) => write[0] === `${root}/agents/cgroup.procs` && write[1] === "300\n"),
    );
  }).pipe(Effect.scoped),
);
