import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ChildProcessSpawner } from "effect/process";

import * as Config from "../config.ts";
import * as HostResources from "./HostResources.ts";

const sample = (
  overrides: Partial<HostResources.PressureSample> = {},
): HostResources.PressureSample => ({
  memorySome: null,
  memoryFull: null,
  memoryScoped: false,
  memoryAvailableShare: 0.5,
  cpuSome: null,
  cpuScoped: false,
  ioFull: null,
  loadPerCpu: null,
  cpuIdle: null,
  diskFreeBytes: null,
  diskTotalBytes: null,
  ...overrides,
});

const GiB = 1024 ** 3;

function linuxHostLayer(
  files: Readonly<Record<string, string>>,
  existingPaths: ReadonlySet<string> = new Set(),
) {
  return HostResources.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcessPlatform, "linux"),
        FileSystem.layerNoop({
          readFileString: (path) =>
            Object.hasOwn(files, path)
              ? Effect.succeed(files[path]!)
              : Effect.fail(new Error(`ENOENT: ${path}`) as never),
          exists: (path) => Effect.succeed(existingPaths.has(path) || Object.hasOwn(files, path)),
        }),
        Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({}),
        Layer.succeed(Config.ServerConfig, {
          baseDir: "/tmp/t3-host-resources-test",
          worktreesDir: "/tmp/t3-host-resources-test/worktrees",
        } as Config.ServerConfig["Service"]),
      ),
    ),
  );
}

describe("host resource pressure", () => {
  it("parses PSI averages and ignores missing or malformed values", () => {
    expect(HostResources.psiAverage("some avg10=12.50 avg60=3.25 total=100", "some", "avg10")).toBe(
      12.5,
    );
    expect(HostResources.psiAverage("full avg10=4.0 avg60=2.0 total=10", "some", "avg10")).toBe(
      null,
    );
    expect(HostResources.psiAverage("some avg10=bad avg60=2.0", "some", "avg10")).toBe(null);
  });

  it("uses cgroup PSI independently of idle CPUs but ignores host pressure while CPUs are idle", () => {
    const scoped = HostResources.nextPressureLevels(
      HostResources.CALM,
      sample({ cpuSome: 70, cpuScoped: true, cpuIdle: 0.8 }),
    );
    const idleHost = HostResources.nextPressureLevels(
      HostResources.CALM,
      sample({ cpuSome: 70, cpuIdle: 0.8 }),
    );
    const saturatedHost = HostResources.nextPressureLevels(
      HostResources.CALM,
      sample({ cpuSome: 70, cpuIdle: 0.05 }),
    );

    expect(scoped.cpu).toBe("severe");
    expect(idleHost.cpu).toBe("none");
    expect(saturatedHost.cpu).toBe("severe");
  });

  it("does not treat memory PSI from unrelated capped jobs as server pressure", () => {
    const unrelatedHostMemory = HostResources.nextPressureLevels(
      HostResources.CALM,
      sample({ memorySome: 80, memoryAvailableShare: 0.3 }),
    );
    const scopedMemory = HostResources.nextPressureLevels(
      HostResources.CALM,
      sample({ memorySome: 30, memoryScoped: true, memoryAvailableShare: 0.3 }),
    );

    expect(unrelatedHostMemory.memory).toBe("none");
    expect(scopedMemory.memory).toBe("elevated");
  });

  it("warns on critically low host memory and disk space", () => {
    const pressure = HostResources.nextPressureLevels(
      HostResources.CALM,
      sample({
        memoryAvailableShare: 0.04,
        diskFreeBytes: 1_000_000,
        diskTotalBytes: 100_000_000_000,
      }),
    );

    expect(pressure.memory).toBe("severe");
    expect(pressure.disk).toBe("severe");
  });

  it("rounds disk capacity readings upward to coarse buckets", () => {
    const rounded = HostResources.roundCoarsely(50_000_000_000);
    expect(rounded).toBeGreaterThanOrEqual(50_000_000_000);
    expect(rounded).toBeLessThan(100_000_000_000);
  });

  it("skips the server leaf cgroup when a sibling agents leaf exists", () => {
    const unit = "/sys/fs/cgroup/user.slice/t3-server.service";
    expect(HostResources.capacityCgroupPaths(`${unit}/server`, true)).toEqual([
      unit,
      "/sys/fs/cgroup/user.slice",
      "/sys/fs/cgroup",
    ]);
    expect(HostResources.capacityCgroupPaths(`${unit}/server`, false)).toEqual([
      `${unit}/server`,
      unit,
      "/sys/fs/cgroup/user.slice",
      "/sys/fs/cgroup",
    ]);
  });

  it.live(
    "keeps host memory when agents run in a sibling agents leaf beside a capped server leaf",
    () => {
      const unit = "/sys/fs/cgroup/user.slice/t3-server.service";
      return Effect.gen(function* () {
        const snapshot = yield* (yield* HostResources.HostResources).read;
        expect(snapshot.totalMemoryBytes).toBe(4 * GiB);
        expect(snapshot.availableMemoryBytes).toBe(2 * GiB);
      }).pipe(
        Effect.provide(
          linuxHostLayer(
            {
              "/proc/self/cgroup": "0::/user.slice/t3-server.service/server\n",
              "/proc/meminfo": `MemTotal:       ${4 * 1024 * 1024} kB\nMemAvailable:   ${2 * 1024 * 1024} kB\n`,
              [`${unit}/server/memory.max`]: `${GiB}\n`,
              [`${unit}/server/memory.current`]: `${512 * 1024 ** 2}\n`,
              [`${unit}/memory.max`]: "max\n",
              "/sys/fs/cgroup/user.slice/memory.max": "max\n",
              "/sys/fs/cgroup/memory.max": "max\n",
            },
            new Set([`${unit}/agents`]),
          ),
        ),
      );
    },
  );

  it.live("grades a container's own cgroup memory pressure instead of host PSI", () =>
    Effect.gen(function* () {
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure.memory).toBe("none");
    }).pipe(
      Effect.provide(
        linuxHostLayer({
          "/proc/self/cgroup": "0::/\n",
          "/proc/meminfo": `MemTotal:       ${192 * 1024 * 1024} kB\nMemAvailable:   ${174 * 1024 * 1024} kB\n`,
          "/proc/pressure/memory": "some avg10=4.70 avg60=4.00\nfull avg10=2.80 avg60=2.40\n",
          "/proc/pressure/cpu": "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n",
          "/proc/pressure/io": "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n",
          "/sys/fs/cgroup/memory.pressure":
            "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n",
          "/sys/fs/cgroup/memory.max": `${192 * GiB}\n`,
          "/sys/fs/cgroup/memory.current": `${18 * GiB}\n`,
        }),
      ),
    ),
  );

  it("attributes tracked processes and parses Linux proc and cgroup counters", () => {
    const fields = Array.from({ length: 20 }, () => "0");
    fields[1] = "7";
    fields[11] = "11";
    fields[12] = "13";
    fields[19] = "17";
    expect(
      HostResources.parseLinuxProcessStat(`42 (agent ) with parens) ${fields.join(" ")}`),
    ).toEqual({
      pid: 42,
      parentPid: 7,
      cpuTicks: 24,
      startTimeTicks: 17,
    });
    expect(HostResources.parseLinuxResidentBytes("Name:\tnode\nVmRSS:\t400 kB\n")).toBe(409_600);
    expect(HostResources.parseUnifiedCgroupPath("0::/system.slice/agent.scope\n")).toBe(
      "/system.slice/agent.scope",
    );
    expect(HostResources.parseUnifiedCgroupPath("0::/system.slice/../root\n")).toBe(null);
    expect(HostResources.parseCgroupMemoryCurrent("409600\n")).toBe(409_600);
    expect(HostResources.parseCgroupMemoryCurrent("")).toBe(null);
    expect(HostResources.parseCgroupCpuUsageUsec("usage_usec 123456\n")).toBe(123_456);
    expect(
      HostResources.parseLinuxSystemCpu(
        "cpu 30 2 3 4 5 6 7 8 9 10\ncpu0 10 2 3 4 5 6 7 8 9 10\ncpu1 20 0 0 0 0 0 0 0 0 0\n",
      ),
    ).toEqual({ total: 65, count: 2 });
  });

  it("parses macOS process readings and ranks aggregate agent load", () => {
    const threadA = ThreadId.make("thread-a");
    const threadB = ThreadId.make("thread-b");
    const darwin = HostResources.parseDarwinAgentProcessTable(
      "42 1 150.0 4096 /usr/local/bin/node\n43 1 20.0 2048 bash\n",
      new Map([
        [42, threadA],
        [43, threadB],
      ]),
    );
    expect(darwin).toEqual([
      { threadId: threadA, agent: "node", memoryBytes: 4_194_304, cpuCores: 1.5 },
      { threadId: threadB, agent: "bash", memoryBytes: 2_097_152, cpuCores: 0.2 },
    ]);
    const ranked = HostResources.rankHostPressureAgents(
      [
        { threadId: threadA, agent: "node", memoryBytes: 4_000_000, cpuCores: 0.4 },
        { threadId: threadA, agent: "shell", memoryBytes: 2_000_000, cpuCores: 0.6 },
        { threadId: threadB, agent: "node", memoryBytes: 7_000_000, cpuCores: 0.8 },
      ],
      "memory",
    );
    expect(ranked.map(({ threadId }) => threadId)).toEqual([threadB, threadA]);
    expect(ranked[1]).toMatchObject({ threadId: threadA, memoryBytes: 6_291_456 });
  });

  it("rounds small and large core counts for agent attribution", () => {
    expect(HostResources.roundCores(0.1)).toBe(0.5);
    expect(HostResources.roundCores(1.7)).toBe(1.5);
    expect(HostResources.roundCores(2.6)).toBe(3);
  });
});
