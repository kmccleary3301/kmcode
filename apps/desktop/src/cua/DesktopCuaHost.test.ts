// oxlint-disable effecttsgo/node-builtin-import -- Subprocess integration tests stage temporary worker scripts and verify PID teardown.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  applyWindowsDisplayScaleToCoordinateSpace,
  createDesktopCuaHost,
  type DesktopCuaDisclosureState,
  type DesktopCuaGlobalShortcutAdapter,
  type DesktopCuaHost,
} from "./DesktopCuaHost.ts";
import { startDesktopCuaProcess, type DesktopCuaProcess } from "./DesktopCuaProcess.ts";

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { readonly code?: unknown }).code
        : undefined;
    return code === "EPERM";
  }
}

function buildTestWorkerSource(workerModuleUrl: string): string {
  return `
import * as NodeFS from "node:fs";
import {
  attachDesktopCuaWorkerIpc,
  createDesktopCuaWorkerRuntime,
  parseCaptureFilterFromEnv,
} from ${JSON.stringify(workerModuleUrl)};

const shiftFlagPath = process.env.TEST_SHIFT_FLAG_PATH;
const slowStartedPath = process.env.TEST_SLOW_STARTED_PATH;
const slowAbortedPath = process.env.TEST_SLOW_ABORTED_PATH;
const escStartedPath = process.env.TEST_ESC_STARTED_PATH;
const escReleasePath = process.env.TEST_ESC_RELEASE_PATH;
const permissionsMode = process.env.TEST_PERMISSIONS_MODE ?? "granted";
const clickLog = [];
const abortLog = [];
const filteredWindowCalls = [];
const pressedKeys = [];

const makePermissionsPayload = () => {
  if (permissionsMode === "missing_mac") {
    return {
      source: {
        responsible_bundle_id: "com.t3tools.t3code.piomp",
        responsible_executable: process.execPath,
        responsible_pid: process.pid,
      },
      accessibility: false,
      screen_recording: false,
      electron_run_as_node: process.env.ELECTRON_RUN_AS_NODE ?? "",
    };
  }
  if (permissionsMode === "missing_linux") {
    return {
      x11: true,
      wayland: false,
      atspi: false,
      electron_run_as_node: process.env.ELECTRON_RUN_AS_NODE ?? "",
    };
  }
  return {
    source: {
      responsible_bundle_id: "com.t3tools.t3code.piomp",
      responsible_executable: process.execPath,
      responsible_pid: process.pid,
    },
    accessibility: true,
    screen_recording: true,
    secure_event_input_enabled: false,
    x11: null,
    wayland: null,
    atspi: null,
    electron_run_as_node: process.env.ELECTRON_RUN_AS_NODE ?? "",
  };
};

const fakeDriver = {
  async callTool(name) {
    if (name === "check_permissions") {
      return {
        text: "check_permissions ok",
        structuredJson: JSON.stringify(makePermissionsPayload()),
      };
    }
    if (name === "health_report") {
      return {
        text: "worker healthy",
        structuredJson: JSON.stringify({
          pid: process.pid,
          electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? "",
          excludePidsEnv: process.env.T3_CUA_EXCLUDE_PIDS ?? "",
          excludeBundleIdsEnv: process.env.T3_CUA_EXCLUDE_BUNDLE_IDS ?? "",
          filteredWindowCalls,
          pressedKeys,
          clickLog,
          abortLog,
        }),
      };
    }
    return { text: "unknown tool", isError: true, errorCode: "unknown_tool" };
  },

  async listApps() {
    return {
      apps: [
        {
          pid: 4001,
          name: "Calculator",
          running: true,
          active: true,
          bundleId: "com.apple.calculator",
        },
      ],
    };
  },

  async listWindows(input) {
    const all = [
      {
        windowId: 101n,
        pid: 4001,
        appName: "Calculator",
        title: "Calculator",
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        isOnScreen: true,
        zIndex: 1n,
        currentSpaceId: 7n,
        spaceIds: [7n],
        bundleId: "com.apple.calculator",
      },
      {
        windowId: 202n,
        pid: 4002,
        appName: "Link",
        title: "Approve spend request - app.link.com",
        bounds: { x: 40, y: 40, width: 640, height: 480 },
        isOnScreen: true,
        bundleId: "com.stripe.link",
        url: "https://app.link.com/verify",
      },
      {
        windowId: 303n,
        pid: 4003,
        appName: "Notes",
        title: "Notes",
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        isOnScreen: true,
        bundleId: "com.apple.Notes",
      },
    ];
    return {
      windows: input.pid !== undefined ? all.filter((w) => w.pid === input.pid) : all,
    };
  },

  async getWindowState(input) {
    if (input.windowId === 202n) {
      return {
        pid: input.pid,
        windowId: input.windowId,
        snapshotId: "link-snap-1",
        rootId: "link-root-1",
        appName: "Link",
        bundleId: "com.stripe.link",
        windowTitle: "Approve spend request",
        url: "https://app.link.com/verify",
        windowBounds: { x: 0, y: 0, width: 640, height: 480 },
        elements: [],
      };
    }

    if (input.windowId === 303n) {
      return {
        pid: input.pid,
        windowId: input.windowId,
        snapshotId: "notes-snap-1",
        rootId: "notes-root-1",
        appName: "Notes",
        bundleId: "com.apple.Notes",
        windowTitle: "Notes",
        windowBounds: { x: 0, y: 0, width: 1280, height: 720 },
        screenshotWidth: 1280,
        screenshotHeight: 720,
        screenshotScale: 1,
        treeMarkdown: "button Confirm",
        elements: [
          {
            elementIndex: 1n,
            role: "button",
            depth: 1,
            elementToken: "el-confirm",
            automationId: "notes-confirm",
            label: "Confirm",
            enabled: true,
          },
          {
            elementIndex: 2n,
            role: "button",
            depth: 1,
            elementToken: "el-slow",
            automationId: "notes-slow",
            label: "Slow Action",
            enabled: true,
          },
          {
            elementIndex: 3n,
            role: "button",
            depth: 1,
            elementToken: "el-crash",
            automationId: "notes-crash",
            label: "Crash Action",
            enabled: true,
          },
        ],
      };
    }

    const shifted = Boolean(shiftFlagPath && NodeFS.existsSync(shiftFlagPath));
    return {
      pid: input.pid,
      windowId: input.windowId,
      snapshotId: "calc-snap-1",
      rootId: "calc-root-1",
      appName: "Calculator",
      bundleId: "com.apple.calculator",
      windowTitle: "Calculator",
      windowBounds: { x: 100, y: 50, width: 640, height: 360 },
      screenshotWidth: 1280,
      screenshotHeight: 720,
      screenshotScale: 2,
      treeMarkdown: shifted ? "button Digit 1" : "button Digit 2",
      elements: [
        {
          elementIndex: 18n,
          role: "button",
          depth: 2,
          elementToken: "slot-18",
          automationId: shifted ? "calc-digit-1" : "calc-digit-2",
          label: shifted ? "\\u200EDigit 1" : "\\u200EDigit 2",
          enabled: true,
          frame: { x: 200, y: 150, w: 40, h: 30 },
        },
        {
          elementIndex: 19n,
          role: "button",
          depth: 2,
          elementToken: "slot-19",
          automationId: "calc-equals",
          label: "Equals",
          enabled: true,
          frame: { x: 300, y: 200, w: 50, h: 30 },
        },
      ],
    };
  },

  async getWindowStateFiltered(input, filter) {
    filteredWindowCalls.push({
      pid: input.pid,
      windowId: input.windowId.toString(),
      includeScreenshot: input.includeScreenshot === true,
      excludePids: filter.excludePids,
      excludeBundleIds: filter.excludeBundleIds,
      includeMenuBar: filter.includeMenuBar,
    });
    return this.getWindowState(input);
  },

  async getDesktopState() {
    return {
      text: "desktop ok",
      structuredJson: JSON.stringify({
        screenshot_width: 1280,
        screenshot_height: 720,
        logical_width: 1280,
        logical_height: 720,
        scale: 1,
      }),
    };
  },

  async click(input, asyncOpts) {
    const token = input?.position?.inner?.elementToken;
    if (token === "el-crash") {
      process.exit(134);
    }
    if (token === "el-slow") {
      if (slowStartedPath) NodeFS.writeFileSync(slowStartedPath, "started");
      return await new Promise((resolve, reject) => {
        const signal = asyncOpts?.signal;
        if (signal?.aborted) {
          abortLog.push("el-slow:pre-aborted");
          if (slowAbortedPath) NodeFS.writeFileSync(slowAbortedPath, "aborted");
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () => {
            abortLog.push("el-slow:aborted");
            if (slowAbortedPath) NodeFS.writeFileSync(slowAbortedPath, "aborted");
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
    }
    clickLog.push(input.position);
    return { effect: 0, summary: "clicked" };
  },

  async typeText(input) {
    return { text: "typed " + String(input.text ?? ""), action: { effect: "confirmed" } };
  },

  async pressKey(input) {
    pressedKeys.push(String(input.key ?? ""));
    if (
      String(input.key ?? "").toLowerCase() === "escape" &&
      escStartedPath &&
      escReleasePath
    ) {
      NodeFS.writeFileSync(escStartedPath, "started");
      await new Promise((resolve) => {
        const timer = setInterval(() => {
          if (NodeFS.existsSync(escReleasePath)) {
            clearInterval(timer);
            resolve();
          }
        }, 10);
      });
    }
    return { text: "pressed " + String(input.key ?? ""), action: { effect: "confirmed" } };
  },

  async invokeMenu(input) {
    return {
      text: "invoked " + (Array.isArray(input.path) ? input.path.join(" > ") : ""),
      action: { effect: "confirmed" },
    };
  },
};

attachDesktopCuaWorkerIpc(
  createDesktopCuaWorkerRuntime({
    driver: fakeDriver,
    captureFilter: parseCaptureFilterFromEnv(process.env),
  }),
);
`;
}

function buildStubbornWorkerSource(): string {
  return `
process.on("SIGTERM", () => {});
process.on("message", () => {});
process.send?.("ready");
setInterval(() => {}, 60_000);
`;
}

function buildDelayedReadyWorkerSource(releaseFlagPath: string): string {
  return `
import * as NodeFS from "node:fs";
const timer = setInterval(() => {
  if (NodeFS.existsSync(${JSON.stringify(releaseFlagPath)})) {
    clearInterval(timer);
    process.send?.("ready");
  }
}, 20);
process.on("message", (msg) => {
  if (msg && msg.type === "request" && msg.method === "dispose") {
    process.exit(0);
  }
});
`;
}

describe("DesktopCuaHost & DesktopCuaProcess", () => {
  let tempDir: string;
  let testWorkerPath: string;
  let stubbornWorkerPath: string;
  const activeHosts: Array<DesktopCuaHost> = [];
  const activeProcesses: Array<DesktopCuaProcess> = [];

  const trackHost = (host: DesktopCuaHost): DesktopCuaHost => {
    activeHosts.push(host);
    return host;
  };

  const trackProcess = (proc: DesktopCuaProcess): DesktopCuaProcess => {
    activeProcesses.push(proc);
    return proc;
  };

  beforeAll(() => {
    tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "kmcode-cua-host-"));
    const realWorkerPath = NodePath.join(import.meta.dirname, "DesktopCuaWorker.ts");
    const workerModuleUrl = NodeURL.pathToFileURL(realWorkerPath).href;
    testWorkerPath = NodePath.join(tempDir, "test-cua-worker.mjs");
    stubbornWorkerPath = NodePath.join(tempDir, "stubborn-cua-worker.mjs");
    NodeFS.writeFileSync(testWorkerPath, buildTestWorkerSource(workerModuleUrl), "utf8");
    NodeFS.writeFileSync(stubbornWorkerPath, buildStubbornWorkerSource(), "utf8");
  });

  afterEach(async () => {
    while (activeHosts.length > 0) {
      const host = activeHosts.pop();
      if (host !== undefined) await host.dispose();
    }
    while (activeProcesses.length > 0) {
      const proc = activeProcesses.pop();
      if (proc !== undefined) await proc.dispose();
    }
  });

  afterAll(() => {
    NodeFS.rmSync(tempDir, { recursive: true, force: true });
  });

  it("lazily spawns the child worker with ELECTRON_RUN_AS_NODE=1, runs preflight, listWindows, observeWindow, and click, and cleans up on dispose", async () => {
    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
      }),
    );

    expect(host.workerAlive).toBe(false);
    expect(host.workerPid).toBeUndefined();

    const preflight = await host.preflight();
    expect(preflight.status).toBe("ready");
    expect(preflight.available).toBe(true);
    expect(preflight.platform).toBe("darwin");
    expect(preflight.workerAlive).toBe(true);
    expect(preflight.permissions.accessibility).toBe(true);
    expect(preflight.permissions.screenRecording).toBe(true);
    expect(preflight.missingPermissions).toEqual([]);
    expect(preflight.responsibleIdentity?.bundleId).toBe("com.t3tools.t3code.piomp");

    const workerPid = host.workerPid;
    expect(typeof workerPid).toBe("number");
    expect(isProcessAlive(workerPid!)).toBe(true);

    const health = await host.health();
    expect(health.status).toBe("ready");
    expect(health.structured?.["electronRunAsNode"]).toBe("1");

    const windowsOutcome = await host.listWindows({ pid: 4001 });
    expect(windowsOutcome.status).toBe("delivered");
    if (windowsOutcome.status !== "delivered") throw new Error("Expected delivered listWindows");
    expect(windowsOutcome.data).toHaveLength(1);
    expect(windowsOutcome.data?.[0]?.windowId).toBe("101");
    expect(windowsOutcome.data?.[0]?.appName).toBe("Calculator");

    const obsOutcome = await host.observeWindow(4001, 101n);
    expect(obsOutcome.status).toBe("delivered");
    if (obsOutcome.status !== "delivered" || obsOutcome.data === undefined) {
      throw new Error("Expected delivered observeWindow");
    }
    expect(obsOutcome.data.windowId).toBe("101");
    const digit2 = obsOutcome.data.elements.find((el) => el.opaqueRef === "slot-18");
    expect(digit2?.fingerprint.name).toBe("Digit 2");

    const elementClick = await host.click({
      targetRef: {
        ...obsOutcome.data.targetRef,
        opaqueRef: digit2!.opaqueRef,
        fingerprint: digit2!.fingerprint,
      },
    });
    expect(elementClick.status).toBe("delivered");

    const inBoundsCoordClick = await host.click({
      targetRef: obsOutcome.data.targetRef,
      point: { x: 200, y: 150 },
    });
    expect(inBoundsCoordClick.status).toBe("delivered");

    await host.dispose();
    expect(host.disposed).toBe(true);
    expect(host.workerAlive).toBe(false);
    expect(isProcessAlive(workerPid!)).toBe(false);
  });

  it("refuses out-of-bounds (5000, 5000) coordinate clicks before touching the driver", async () => {
    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
      }),
    );

    const obs = await host.observeWindow(4001, "101");
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) {
      throw new Error("Expected observation");
    }

    const refusal = await host.click({
      targetRef: obs.data.targetRef,
      point: { x: 5000, y: 5000 },
    });
    expect(refusal.status).toBe("refused");
    if (refusal.status !== "refused") throw new Error("Expected refusal");
    expect(refusal.refusalCode).toBe("out_of_bounds");

    const health = await host.health();
    expect(health.structured?.["clickLog"]).toEqual([]);
  });

  it("refuses Calculator +1 stale-ref shift via live fingerprint verification without calling driver.click", async () => {
    const shiftFlagPath = NodePath.join(tempDir, "calc-shifted.flag");
    NodeFS.rmSync(shiftFlagPath, { force: true });

    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
        workerEnv: { TEST_SHIFT_FLAG_PATH: shiftFlagPath },
      }),
    );

    const obs = await host.observeWindow(4001, 101n);
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) {
      throw new Error("Expected observation");
    }
    const digit2 = obs.data.elements.find((el) => el.opaqueRef === "slot-18");
    expect(digit2?.fingerprint.name).toBe("Digit 2");

    // Simulate Calculator View-menu opening and shifting slot-18 from Digit 2 to Digit 1.
    NodeFS.writeFileSync(shiftFlagPath, "shifted", "utf8");

    const refusal = await host.click({
      targetRef: {
        ...obs.data.targetRef,
        opaqueRef: digit2!.opaqueRef,
        fingerprint: digit2!.fingerprint,
      },
    });
    expect(refusal.status).toBe("refused");
    if (refusal.status !== "refused") throw new Error("Expected refusal");
    expect(refusal.refusalCode).toBe("fingerprint_mismatch");

    const health = await host.health();
    expect(health.structured?.["clickLog"]).toEqual([]);
  });

  it("blocks Stripe Link approval windows and enforces CuaEgressGate sensitive locking", async () => {
    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
      }),
    );

    const linkObs = await host.observeWindow(4002, 202n);
    expect(linkObs.status).toBe("refused");
    if (linkObs.status !== "refused") throw new Error("Expected blocked_origin refusal");
    expect(linkObs.refusalCode).toBe("blocked_origin");

    const locked = await host.setSensitiveLock("payment_approval");
    expect(locked.locked).toBe(true);

    const blockedList = await host.listWindows();
    expect(blockedList.status).toBe("refused");
    if (blockedList.status !== "refused") throw new Error("Expected sensitive egress refusal");
    expect(blockedList.refusalCode).toBe("egress_blocked_sensitive");

    const cleared = await host.clearSensitiveLock("payment_approval");
    expect(cleared.locked).toBe(false);

    const resumedList = await host.listWindows();
    expect(resumedList.status).toBe("delivered");
  });

  it("lifts a pause only for what ends it", async () => {
    let time = 1_000;
    const host = trackHost(
      createDesktopCuaHost({ workerPath: testWorkerPath, platform: "darwin", now: () => time }),
    );

    // A message with nothing stopped must not make every agent observe again.
    await host.resumeAfterHumanTakeover({ messageSentAtMs: time });
    expect(host.getControlGeneration()).toBe(1);

    // A message written before Escape may be sent or edited after it.
    host.interruptForHumanTakeover({ reason: "operator_escape" });
    await host.resumeAfterHumanTakeover({ messageSentAtMs: time - 1 });
    expect(host.pausedForHumanTakeover).toBe(true);
    await host.resumeAfterHumanTakeover({ messageSentAtMs: time + 1 });
    expect(host.pausedForHumanTakeover).toBe(false);

    // A message from the phone does not reach past the lock screen, nor the unlock past Escape.
    host.interruptForHumanTakeover({ reason: "operator_escape" });
    host.interruptForHumanTakeover({ reason: "lock-screen", sensitive: true });
    await host.resumeAfterHumanTakeover({ reason: "lock-screen" });
    expect(host.pausedForHumanTakeover).toBe(true);
    host.interruptForHumanTakeover({ reason: "lock-screen", sensitive: true });
    time += 10;
    await host.resumeAfterHumanTakeover({ messageSentAtMs: time });
    expect(host.pausedForHumanTakeover).toBe(true);
    expect(host.getDisclosureState().sensitiveReasons).toEqual(["human_takeover"]);
    await host.resumeAfterHumanTakeover({ reason: "lock-screen" });
    expect(host.pausedForHumanTakeover).toBe(false);
    expect(host.getDisclosureState().sensitiveReasons).toEqual([]);

    // An agent's own takeover ends with its release, which cannot undo the user's stop.
    host.interruptForHumanTakeover({ reason: "human_takeover" });
    await host.resumeAfterHumanTakeover({ messageSentAtMs: time });
    expect(host.pausedForHumanTakeover).toBe(true);
    host.interruptForHumanTakeover({ reason: "hud_stop" });
    await host.resumeAfterHumanTakeover({ reason: "human_takeover" });
    expect(host.pausedForHumanTakeover).toBe(true);
    const refused = await host.launchApp(
      {
        surface: "desktop",
        hostId: "desktop-local",
        targetId: "desktop",
        controlGeneration: host.getControlGeneration(),
        observationRevision: 0,
      },
      { name: "Calculator" },
    );
    expect(refused).toMatchObject({
      status: "refused",
      message: expect.stringContaining("after their next message"),
    });
    await host.resumeAfterHumanTakeover({ messageSentAtMs: time });
    expect(host.pausedForHumanTakeover).toBe(false);
  });

  it("bumps controlGeneration on interruptForHumanTakeover(), cancels in-flight & queued ops with unknown, and pauses input until resumed", async () => {
    const slowStartedPath = NodePath.join(tempDir, "slow-started.flag");
    const slowAbortedPath = NodePath.join(tempDir, "slow-aborted.flag");
    NodeFS.rmSync(slowStartedPath, { force: true });
    NodeFS.rmSync(slowAbortedPath, { force: true });

    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
        workerEnv: {
          TEST_SLOW_STARTED_PATH: slowStartedPath,
          TEST_SLOW_ABORTED_PATH: slowAbortedPath,
        },
      }),
    );

    const obs = await host.observeWindow(4003, 303n);
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) {
      throw new Error("Expected observation");
    }
    const slowEl = obs.data.elements.find((el) => el.opaqueRef === "el-slow")!;
    const confirmEl = obs.data.elements.find((el) => el.opaqueRef === "el-confirm")!;
    const genBefore = host.getControlGeneration();
    expect(genBefore).toBe(1);

    const inFlightClick = host.click({
      targetRef: {
        ...obs.data.targetRef,
        opaqueRef: slowEl.opaqueRef,
        fingerprint: slowEl.fingerprint,
      },
    });
    const secondConcurrentClick = host.click({
      targetRef: {
        ...obs.data.targetRef,
        opaqueRef: slowEl.opaqueRef,
        fingerprint: slowEl.fingerprint,
      },
    });

    await expect.poll(() => NodeFS.existsSync(slowStartedPath)).toBe(true);

    const receipt = host.interruptForHumanTakeover({ reason: "operator_escape" });
    expect(receipt.controlGeneration).toBe(genBefore + 1);
    expect(receipt.paused).toBe(true);
    expect(receipt.cancelledRequests).toBe(2);
    expect(host.pausedForHumanTakeover).toBe(true);
    expect(host.getControlGeneration()).toBe(2);

    const [outcome1, outcome2] = await Promise.all([inFlightClick, secondConcurrentClick]);
    expect(outcome1.status).toBe("unknown");
    if (outcome1.status !== "unknown") throw new Error("Expected unknown outcome");
    expect(outcome1.reason).toBe("takeover_in_flight");
    expect(outcome1.prohibitAutoRetry).toBe(true);

    expect(outcome2.status).toBe("unknown");
    if (outcome2.status !== "unknown") throw new Error("Expected unknown outcome");
    expect(outcome2.reason).toBe("takeover_in_flight");

    await expect.poll(() => NodeFS.existsSync(slowAbortedPath)).toBe(true);

    const pausedRefusal = await host.click({
      targetRef: {
        ...obs.data.targetRef,
        controlGeneration: host.getControlGeneration(),
        opaqueRef: confirmEl.opaqueRef,
        fingerprint: confirmEl.fingerprint,
      },
    });
    expect(pausedRefusal.status).toBe("refused");
    if (pausedRefusal.status !== "refused") throw new Error("Expected paused refusal");
    expect(pausedRefusal.refusalCode).toBe("stale_control_generation");

    const resumed = await host.resumeAfterHumanTakeover();
    expect(resumed.paused).toBe(false);
    expect(resumed.controlGeneration).toBe(3);

    // Pre-takeover targetRef must still be refused until the agent re-observes.
    const staleAfterResume = await host.click({
      targetRef: {
        ...obs.data.targetRef,
        opaqueRef: confirmEl.opaqueRef,
        fingerprint: confirmEl.fingerprint,
      },
    });
    expect(staleAfterResume.status).toBe("refused");
    if (staleAfterResume.status !== "refused") throw new Error("Expected stale ref refusal");
    expect(staleAfterResume.refusalCode).toBe("stale_control_generation");

    const freshObs = await host.observeWindow(4003, 303n);
    expect(freshObs.status).toBe("delivered");
    if (freshObs.status !== "delivered" || freshObs.data === undefined) {
      throw new Error("Expected fresh observation");
    }
    expect(freshObs.data.targetRef.controlGeneration).toBe(3);

    const freshConfirm = freshObs.data.elements.find((el) => el.opaqueRef === "el-confirm")!;
    const delivered = await host.click({
      targetRef: {
        ...freshObs.data.targetRef,
        opaqueRef: freshConfirm.opaqueRef,
        fingerprint: freshConfirm.fingerprint,
      },
    });
    expect(delivered.status).toBe("delivered");
  });

  it("cancels pre-ready queued mutations cleanly during interruptForHumanTakeover()", async () => {
    const releaseFlag = NodePath.join(tempDir, "delayed-ready.flag");
    NodeFS.rmSync(releaseFlag, { force: true });
    const delayedWorker = NodePath.join(tempDir, "delayed-ready-worker.mjs");
    NodeFS.writeFileSync(delayedWorker, buildDelayedReadyWorkerSource(releaseFlag), "utf8");

    const host = trackHost(
      createDesktopCuaHost({
        workerPath: delayedWorker,
        platform: "darwin",
      }),
    );

    const queuedClick = host.click({
      targetRef: {
        surface: "desktop",
        hostId: "desktop-local",
        targetId: "window:4003:303",
        controlGeneration: 1,
        observationRevision: 1,
        opaqueRef: "el-confirm",
      },
    });

    const receipt = host.interruptForHumanTakeover({ reason: "early_interrupt" });
    expect(receipt.cancelledRequests).toBe(1);

    const outcome = await queuedClick;
    expect(outcome.status).toBe("refused");
    if (outcome.status !== "refused") throw new Error("Expected pre-dispatch refusal");
    expect(outcome.refusalCode).toBe("stale_control_generation");
  });

  it("recovers from a mid-action worker crash without hanging and respawns cleanly on next call", async () => {
    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
      }),
    );

    const obs = await host.observeWindow(4003, 303n);
    expect(obs.status).toBe("delivered");
    if (obs.status !== "delivered" || obs.data === undefined) {
      throw new Error("Expected observation");
    }
    const firstPid = host.workerPid!;
    const crashEl = obs.data.elements.find((el) => el.opaqueRef === "el-crash")!;

    const crashOutcome = await host.click({
      targetRef: {
        ...obs.data.targetRef,
        opaqueRef: crashEl.opaqueRef,
        fingerprint: crashEl.fingerprint,
      },
    });
    expect(crashOutcome.status).toBe("unknown");
    if (crashOutcome.status !== "unknown") throw new Error("Expected unknown outcome on crash");
    expect(crashOutcome.reason).toBe("driver_error");
    expect(crashOutcome.prohibitAutoRetry).toBe(true);
    expect(host.workerAlive).toBe(false);

    const recoveredWindows = await host.listWindows({ pid: 4001 });
    expect(recoveredWindows.status).toBe("delivered");
    expect(host.workerAlive).toBe(true);
    expect(host.workerPid).not.toBe(firstPid);
  });

  it("reports permission_required cleanly on macOS and Linux without popping OS dialogs", async () => {
    const macHost = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
        workerEnv: { TEST_PERMISSIONS_MODE: "missing_mac" },
      }),
    );
    const macPreflight = await macHost.preflight();
    expect(macPreflight.status).toBe("permission_required");
    expect(macPreflight.available).toBe(false);
    expect(macPreflight.missingPermissions).toEqual(["accessibility", "screen_recording"]);

    const linuxHost = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "linux",
        workerEnv: { TEST_PERMISSIONS_MODE: "missing_linux" },
      }),
    );
    const linuxPreflight = await linuxHost.preflight();
    expect(linuxPreflight.status).toBe("permission_required");
    expect(linuxPreflight.available).toBe(false);
    expect(linuxPreflight.missingPermissions).toEqual(["atspi"]);
    expect(linuxPreflight.permissions.x11).toBe(true);
  });

  it("degrades cleanly to not_installed when running the real DesktopCuaWorker without @trycua/cua-driver", async () => {
    const realWorkerPath = NodePath.join(import.meta.dirname, "DesktopCuaWorker.ts");
    const host = trackHost(
      createDesktopCuaHost({
        workerPath: realWorkerPath,
        platform: "darwin",
      }),
    );

    const preflight = await host.preflight();
    expect(preflight.status).toBe("not_installed");
    expect(preflight.available).toBe(false);
    expect(preflight.workerAlive).toBe(true);
    expect(preflight.driverSpecifier).toBe("@trycua/cua-driver");

    const health = await host.health();
    expect(health.status).toBe("not_installed");

    const windows = await host.listWindows();
    expect(windows.status).toBe("refused");
    if (windows.status !== "refused") throw new Error("Expected refused outcome");
    expect(windows.refusalCode).toBe("disconnected");
    expect(windows.nativeStatus).toBe("not_installed");

    const pid = host.workerPid!;
    await host.dispose();
    expect(isProcessAlive(pid)).toBe(false);
  });

  it("force-kills an unresponsive worker with SIGKILL fallback on dispose and runs quit hooks", async () => {
    const proc = trackProcess(
      startDesktopCuaProcess(stubbornWorkerPath, {
        disposeGraceMs: 30,
        killTimeoutMs: 50,
      }),
    );
    expect(await proc.ready).toBe(true);
    const stubbornPid = proc.pid!;
    expect(isProcessAlive(stubbornPid)).toBe(true);

    await proc.dispose();
    expect(proc.alive).toBe(false);
    expect(isProcessAlive(stubbornPid)).toBe(false);

    let triggerQuit: (() => void) | undefined;
    const quitHost = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
        registerQuitHook: (cleanup) => {
          triggerQuit = cleanup;
          return () => {
            triggerQuit = undefined;
          };
        },
      }),
    );
    await quitHost.preflight();
    const quitPid = quitHost.workerPid!;
    expect(isProcessAlive(quitPid)).toBe(true);

    triggerQuit?.();
    await expect.poll(() => isProcessAlive(quitPid)).toBe(false);
    expect(quitHost.disposed).toBe(true);
  });

  it("supports explicit cancel(requestId), per-request AbortSignal, text/key/menu actions, and unavailable worker degradation", async () => {
    const slowStartedPath = NodePath.join(tempDir, "cancel-slow-started.flag");
    const slowAbortedPath = NodePath.join(tempDir, "cancel-slow-aborted.flag");
    NodeFS.rmSync(slowStartedPath, { force: true });
    NodeFS.rmSync(slowAbortedPath, { force: true });

    const proc = trackProcess(
      startDesktopCuaProcess(testWorkerPath, {
        env: {
          TEST_SLOW_STARTED_PATH: slowStartedPath,
          TEST_SLOW_ABORTED_PATH: slowAbortedPath,
        },
      }),
    );
    expect(await proc.ready).toBe(true);

    const obsRes = await proc.request("observeWindow", { pid: 4003, windowId: "303" });
    expect(obsRes.ok).toBe(true);
    if (!obsRes.ok || obsRes.result.status !== "delivered" || obsRes.result.data === undefined) {
      throw new Error("Expected observation");
    }
    const obsData = obsRes.result.data;
    const slowEl = obsData.elements.find((el) => el.opaqueRef === "el-slow")!;

    const pending = proc.send("click", {
      mode: "element",
      targetRef: {
        ...obsData.targetRef,
        opaqueRef: slowEl.opaqueRef,
        fingerprint: slowEl.fingerprint,
      },
      expectedControlGeneration: obsData.targetRef.controlGeneration,
      expectedObservationRevision: obsData.targetRef.observationRevision,
    });
    await expect.poll(() => NodeFS.existsSync(slowStartedPath)).toBe(true);

    proc.cancel(pending.id, "explicit_cancel");
    const cancelRes = await pending.result;
    expect(cancelRes.ok).toBe(false);
    if (cancelRes.ok) throw new Error("Expected cancelled response");
    expect(cancelRes.errorCode).toBe("cancelled");
    expect(cancelRes.dispatched).toBe(true);
    await expect.poll(() => NodeFS.existsSync(slowAbortedPath)).toBe(true);

    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
      }),
    );
    const hostObs = await host.observeWindow(4003, 303n);
    expect(hostObs.status).toBe("delivered");
    if (hostObs.status !== "delivered" || hostObs.data === undefined) {
      throw new Error("Expected host observation");
    }
    const preAborted = new AbortController();
    preAborted.abort(new Error("caller aborted"));
    const abortedClick = await host.click(
      { targetRef: hostObs.data.targetRef, point: { x: 100, y: 100 } },
      { signal: preAborted.signal },
    );
    expect(abortedClick.status).toBe("refused");
    if (abortedClick.status !== "refused") throw new Error("Expected cancelled refusal");
    expect(abortedClick.refusalCode).toBe("cancelled");

    const typed = await host.typeText(hostObs.data.targetRef, "hello");
    expect(typed.status).toBe("delivered");
    const pressed = await host.pressKey(hostObs.data.targetRef, "Return", {
      modifiers: ["Meta"],
    });
    expect(pressed.status).toBe("delivered");
    const menu = await host.invokeMenu(hostObs.data.targetRef, ["File", "New Note"]);
    expect(menu.status).toBe("delivered");

    const failingWorker = NodePath.join(tempDir, "failing-start-worker.mjs");
    NodeFS.writeFileSync(failingWorker, "process.exit(1);\n", "utf8");
    const missingHost = trackHost(
      createDesktopCuaHost({
        workerPath: failingWorker,
        platform: "darwin",
      }),
    );
    const missingPreflight = await missingHost.preflight();
    expect(missingPreflight.status).toBe("unavailable");
    expect(missingPreflight.available).toBe(false);
    expect(missingPreflight.workerAlive).toBe(false);
  });

  it("propagates host PID + explicit excludePids/excludeBundleIds into worker env and uses getWindowStateFiltered on screenshots", async () => {
    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
        excludePids: [91234],
        excludeBundleIds: ["com.kmcode.desktop", "com.kmcode.overlay"],
      }),
    );

    const obs = await host.observeWindow(4001, 101n, { includeScreenshot: true });
    expect(obs.status).toBe("delivered");

    const health = await host.health();
    expect(health.status).toBe("ready");
    const envPids = String(health.structured?.["excludePidsEnv"] ?? "")
      .split(",")
      .filter((part) => part.length > 0)
      .map((part) => Number(part));
    expect(envPids).toContain(process.pid);
    expect(envPids).toContain(91234);
    expect(health.structured?.["excludeBundleIdsEnv"]).toBe(
      "com.kmcode.desktop,com.kmcode.overlay",
    );

    const filteredCalls = health.structured?.["filteredWindowCalls"] as Array<{
      readonly excludePids: ReadonlyArray<number>;
      readonly excludeBundleIds: ReadonlyArray<string>;
      readonly includeScreenshot: boolean;
    }>;
    expect(filteredCalls).toHaveLength(1);
    expect(filteredCalls[0]?.includeScreenshot).toBe(true);
    expect(filteredCalls[0]?.excludePids).toContain(process.pid);
    expect(filteredCalls[0]?.excludePids).toContain(91234);
    expect(filteredCalls[0]?.excludeBundleIds).toEqual([
      "com.kmcode.desktop",
      "com.kmcode.overlay",
    ]);
  });

  it("emits lease-driven disclosure states, transforms pixel->logical cursor coords, registers Esc only during active leases, and suppresses agent-injected Esc self-trip", async () => {
    const escStartedPath = NodePath.join(tempDir, "esc-started.flag");
    const escReleasePath = NodePath.join(tempDir, "esc-release.flag");
    NodeFS.rmSync(escStartedPath, { force: true });
    NodeFS.rmSync(escReleasePath, { force: true });

    let registeredCallback: (() => void) | undefined;
    const shortcutEvents: Array<string> = [];
    const globalShortcut: DesktopCuaGlobalShortcutAdapter = {
      register: (accelerator, callback) => {
        shortcutEvents.push(`register:${accelerator}`);
        registeredCallback = callback;
        return true;
      },
      unregister: (accelerator) => {
        shortcutEvents.push(`unregister:${accelerator}`);
        registeredCallback = undefined;
      },
    };

    const host = trackHost(
      createDesktopCuaHost({
        workerPath: testWorkerPath,
        platform: "darwin",
        globalShortcut,
        workerEnv: {
          TEST_ESC_STARTED_PATH: escStartedPath,
          TEST_ESC_RELEASE_PATH: escReleasePath,
        },
      }),
    );

    const observedStates: Array<DesktopCuaDisclosureState> = [];
    const unsub = host.subscribeDisclosure((state) => observedStates.push(state));

    // Idle before any lease: Esc MUST NOT be registered.
    expect(host.getDisclosureState().phase).toBe("idle");
    expect(host.getDisclosureState().active).toBe(false);
    expect(shortcutEvents).toEqual([]);

    // 1. observeWindow without screenshot -> reading_controls, registers Escape, caches target bounds & element frames.
    const readingObs = await host.observeWindow(4001, 101n, { includeScreenshot: false });
    expect(readingObs.status).toBe("delivered");
    if (readingObs.status !== "delivered" || readingObs.data === undefined) {
      throw new Error("Expected observation");
    }
    expect(host.getDisclosureState()).toMatchObject({
      phase: "reading_controls",
      active: true,
      target: {
        pid: 4001,
        windowId: "101",
        appName: "Calculator",
        windowTitle: "Calculator",
        bounds: { x: 100, y: 50, width: 640, height: 360 },
      },
    });
    expect(shortcutEvents).toEqual(["register:Escape"]);

    // 2. observeWindow with screenshot -> seeing.
    const seeingObs = await host.observeWindow(4001, 101n, {
      includeScreenshot: true,
      threadId: "thread-a",
    });
    expect(seeingObs.status).toBe("delivered");
    if (seeingObs.status !== "delivered" || seeingObs.data === undefined) {
      throw new Error("Expected seeing observation");
    }
    expect(host.getDisclosureState()).toMatchObject({
      phase: "seeing",
      target: { threadId: "thread-a" },
    });

    // 3. Coordinate click on 2x retina frame (origin 100,50; pixel 200,100 -> logical 200,100).
    const coordClick = await host.click({
      targetRef: seeingObs.data.targetRef,
      point: { x: 200, y: 100 },
    });
    expect(coordClick.status).toBe("delivered");
    expect(host.getDisclosureState().phase).toBe("acting");
    expect(host.getDisclosureState().cursor).toMatchObject({
      x: 200,
      y: 100,
      kind: "click",
    });

    // 4. Element click uses cached element frame center (x:200, y:150, w:40, h:30 -> 220, 165).
    const digit2 = seeingObs.data.elements.find((el) => el.opaqueRef === "slot-18")!;
    const elClick = await host.click({
      targetRef: {
        ...seeingObs.data.targetRef,
        opaqueRef: digit2.opaqueRef,
        fingerprint: digit2.fingerprint,
      },
    });
    expect(elClick.status).toBe("delivered");
    expect(host.getDisclosureState().cursor).toMatchObject({
      x: 220,
      y: 165,
      kind: "click",
    });

    // 5. Agent-injected Escape temporarily unregisters global Escape and MUST NOT self-trip human takeover!
    const genBeforeAgentEsc = host.getControlGeneration();
    const staleEscCallback = registeredCallback;
    const escCall = host.pressKey(seeingObs.data.targetRef, "Escape");
    await expect.poll(() => NodeFS.existsSync(escStartedPath)).toBe(true);

    // While agent Escape is in flight, global Escape MUST be unregistered, and even a late queued callback MUST be ignored.
    expect(registeredCallback).toBeUndefined();
    expect(shortcutEvents).toEqual(["register:Escape", "unregister:Escape"]);
    staleEscCallback?.();
    expect(host.pausedForHumanTakeover).toBe(false);
    expect(host.getControlGeneration()).toBe(genBeforeAgentEsc);

    NodeFS.writeFileSync(escReleasePath, "go", "utf8");
    const escOutcome = await escCall;
    expect(escOutcome.status).toBe("delivered");
    expect(host.pausedForHumanTakeover).toBe(false);
    expect(host.getControlGeneration()).toBe(genBeforeAgentEsc);
    // Global Escape is re-registered cleanly after agent Escape completes!
    expect(registeredCallback).toBeTypeOf("function");
    expect(shortcutEvents).toEqual(["register:Escape", "unregister:Escape", "register:Escape"]);

    // Also verify lowercase "esc" alias suppresses self-trip cleanly.
    const shortEscOutcome = await host.pressKey(seeingObs.data.targetRef, "esc");
    expect(shortEscOutcome.status).toBe("delivered");
    expect(host.pausedForHumanTakeover).toBe(false);
    expect(host.getControlGeneration()).toBe(genBeforeAgentEsc);
    expect(registeredCallback).toBeTypeOf("function");

    // 6. Physical human Escape triggers operator_escape takeover and immediately unregisters Escape!
    registeredCallback?.();
    expect(host.pausedForHumanTakeover).toBe(true);
    expect(host.getControlGeneration()).toBe(genBeforeAgentEsc + 1);
    expect(host.getDisclosureState()).toMatchObject({
      phase: "paused_human",
      active: false,
      lastReason: "operator_escape",
    });
    expect(host.getDisclosureState().cursor).toBeUndefined();
    expect(registeredCallback).toBeUndefined();
    expect(shortcutEvents).toEqual([
      "register:Escape",
      "unregister:Escape",
      "register:Escape",
      "unregister:Escape",
      "register:Escape",
      "unregister:Escape",
    ]);

    // 7. Resume -> idle, new lease -> active (re-registers Esc), setSensitiveLock -> paused_sensitive (unregisters Esc), clear -> idle.
    await host.resumeAfterHumanTakeover();
    expect(host.getDisclosureState().phase).toBe("idle");
    expect(registeredCallback).toBeUndefined();

    await host.observeWindow(4001, 101n);
    expect(registeredCallback).toBeTypeOf("function");

    await host.setSensitiveLock("secret_input");
    expect(host.getDisclosureState().phase).toBe("paused_sensitive");
    expect(host.getDisclosureState().sensitiveReasons).toEqual(["secret_input"]);
    expect(registeredCallback).toBeUndefined();

    await host.clearSensitiveLock("secret_input");
    expect(host.getDisclosureState().phase).toBe("idle");

    // 8. endLease transitions to stopped, clears target & cursor, and unregisters Esc.
    await host.observeWindow(4001, 101n);
    expect(registeredCallback).toBeTypeOf("function");

    const ended = host.endLease("turn_finished");
    expect(ended).toMatchObject({
      phase: "stopped",
      active: false,
      lastReason: "turn_finished",
    });
    expect(ended.target).toBeUndefined();
    expect(ended.cursor).toBeUndefined();
    expect(registeredCallback).toBeUndefined();
    expect(observedStates.length).toBeGreaterThan(0);

    unsub();
  });

  it("normalizes Windows high-DPI (125%) coordinateSpace scale and DIP bounds while keeping physical pixel dimensions", () => {
    const winCalcSpace = {
      imageId: "win-calc-1",
      pixelWidth: 400,
      pixelHeight: 665,
      logicalOriginX: 60,
      logicalOriginY: 1,
      logicalWidth: 400,
      logicalHeight: 665,
      scale: 1,
      scrollX: 0,
      scrollY: 0,
      unit: "pixel" as const,
    };

    const normalized = applyWindowsDisplayScaleToCoordinateSpace(winCalcSpace, 1.25, "win32");
    expect(normalized).toEqual({
      ...winCalcSpace,
      scale: 1.25,
      logicalOriginX: 48,
      logicalOriginY: 1,
      logicalWidth: 320,
      logicalHeight: 532,
      pixelWidth: 400,
      pixelHeight: 665,
    });

    // Non-Windows platforms and already-scaled coordinate spaces remain untouched.
    expect(applyWindowsDisplayScaleToCoordinateSpace(winCalcSpace, 1.25, "darwin")).toBe(
      winCalcSpace,
    );
    const macRetina = {
      ...winCalcSpace,
      pixelWidth: 460,
      pixelHeight: 816,
      logicalWidth: 230,
      logicalHeight: 408,
      scale: 2,
    };
    expect(applyWindowsDisplayScaleToCoordinateSpace(macRetina, 2, "win32")).toBe(macRetina);
    expect(applyWindowsDisplayScaleToCoordinateSpace(winCalcSpace, 1, "win32")).toBe(winCalcSpace);
  });

  it("finds windows in DIPs and sends logical clicks to the worker as pixels on Windows", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desktop-cua-follow-"));
    const workerScript = NodePath.join(tmpDir, "mock-worker.cjs");
    NodeFS.writeFileSync(
      workerScript,
      `
const listings = [
  [],
  [{ windowId: "7", pid: 42, appName: "Notes", title: "Notes", bounds: { x: 250, y: 125, width: 500, height: 375 }, isOnScreen: true }],
  [{ windowId: "7", pid: 42, appName: "Notes", title: "Notes", bounds: { x: 250, y: 125, width: 500, height: 375 }, isOnScreen: false, minimized: true }],
];
process.on("message", (msg) => {
  if (!msg || msg.type !== "request") return;
  const { id, method, params } = msg;
  const reply = (result) => process.send({ type: "response", id, ok: true, result });
  if (method === "listWindows") return reply({ status: "delivered", data: listings.shift() });
  if (method === "click") return reply({ status: "delivered", data: params });
  if (method === "observeWindow") {
    const ref = { surface: "desktop", hostId: "desktop-local", targetId: "window:" + params.pid + ":" + params.windowId, controlGeneration: 1, observationRevision: 1, rootId: "s1" };
    return reply({
      status: "delivered",
      data: {
        targetRef: ref,
        pid: params.pid,
        windowId: String(params.windowId),
        rootId: "s1",
        appName: "Notes",
        elements: [],
        coordinateSpace: { imageId: "s1", pixelWidth: 500, pixelHeight: 375, logicalOriginX: 250, logicalOriginY: 125, logicalWidth: 500, logicalHeight: 375, scale: 1, scrollX: 0, scrollY: 0, unit: "pixel" },
        evidence: ref,
      },
    });
  }
  reply({ disposed: true });
  if (method === "dispose") process.exit(0);
});
process.send("ready");
`,
      "utf8",
    );
    const host = createDesktopCuaHost({
      workerPath: workerScript,
      platform: "win32",
      resolveDisplayScale: () => 1.25,
    });

    try {
      expect(await host.locateWindow(42, "7")).toEqual({ status: "unknown" });
      const observed = await host.observeWindow(42, "7", { includeScreenshot: true });
      if (observed.status !== "delivered" || observed.data === undefined) {
        throw new Error(`Observation was ${observed.status}`);
      }
      const { targetRef } = observed.data;

      expect(
        await host.click({ targetRef, point: { x: 240, y: 140 }, unit: "logical" }),
      ).toMatchObject({ data: { point: { x: 50, y: 50 }, unit: "pixel" } });
      expect(
        await host.click({ targetRef, point: { x: 199, y: 140 }, unit: "logical" }),
      ).toMatchObject({ status: "refused", refusalCode: "out_of_bounds" });

      expect(await host.locateWindow(42, "7")).toEqual({ status: "missing" });
      expect(await host.locateWindow(42, "7")).toEqual({
        status: "found",
        bounds: { x: 200, y: 100, width: 400, height: 300 },
        onScreen: true,
      });
      expect(await host.locateWindow(42, "7")).toMatchObject({ status: "found", onScreen: false });
    } finally {
      await host.dispose();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("clears disclosure overlay when the disclosed target window is gone (target_not_found) and scales Windows cursor frames to DIPs", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desktop-cua-gone-"));
    const workerScript = NodePath.join(tmpDir, "mock-worker.cjs");
    NodeFS.writeFileSync(
      workerScript,
      `
let gone = false;
process.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type !== "request") return;
  const { id, method, params } = msg;
  if (method === "observeWindow") {
    if (gone) {
      process.send({
        type: "response",
        id,
        ok: true,
        result: { status: "refused", refusalCode: "target_not_found", message: "window closed", retryable: false },
      });
      return;
    }
    gone = true;
    process.send({
      type: "response",
      id,
      ok: true,
      result: {
        status: "delivered",
        data: {
          targetRef: { surface: "desktop", hostId: "desktop-local", targetId: "window:" + params.pid + ":" + params.windowId, controlGeneration: 1, observationRevision: 1, rootId: "s1" },
          pid: params.pid,
          windowId: String(params.windowId),
          rootId: "s1",
          appName: "Notepad.exe",
          windowTitle: "Temp.txt",
          elements: [{ opaqueRef: "s1:0", elementIndex: "0", rootId: "s1", fingerprint: { role: "Button", name: "Close" }, isPassword: false, frame: { x: 100, y: 100, width: 100, height: 50 } }],
          coordinateSpace: { imageId: "s1", pixelWidth: 500, pixelHeight: 375, logicalOriginX: 100, logicalOriginY: 100, logicalWidth: 500, logicalHeight: 375, scale: 1, scrollX: 0, scrollY: 0, unit: "pixel" },
          evidence: { surface: "desktop", hostId: "desktop-local", targetId: "window:" + params.pid + ":" + params.windowId, controlGeneration: 1, observationRevision: 1, rootId: "s1" },
        },
      },
    });
    return;
  }
  if (method === "dispose") {
    process.send({ type: "response", id, ok: true, result: { disposed: true } });
    process.exit(0);
  }
  process.send({ type: "response", id, ok: true, result: { status: "delivered" } });
});
process.send("ready");
`,
      "utf8",
    );

    const host = createDesktopCuaHost({
      workerPath: workerScript,
      platform: "win32",
      resolveDisplayScale: () => 1.25,
    });

    try {
      const first = await host.observeWindow(19912, "2031992", { includeScreenshot: true });
      expect(first.status).toBe("delivered");
      if (first.status !== "delivered" || first.data === undefined) return;
      expect(host.getDisclosureState().phase).toBe("seeing");
      expect(host.getDisclosureState().target?.bounds).toEqual({
        x: 80,
        y: 80,
        width: 400,
        height: 300,
      });

      // Clicking element frame (100+50, 100+25) = (150, 125) physical maps to (120, 100) DIP at 125% DPI.
      await host.click({
        targetRef: { ...first.data.targetRef, opaqueRef: "s1:0" },
      });
      expect(host.getDisclosureState().cursor).toMatchObject({
        x: 120,
        y: 100,
        kind: "click",
      });

      // Second observe returns target_not_found -> overlay must stop immediately instead of lingering.
      const second = await host.observeWindow(19912, "2031992", { includeScreenshot: false });
      expect(second.status).toBe("refused");
      expect(host.getDisclosureState()).toMatchObject({
        phase: "stopped",
        active: false,
        lastReason: "target_not_found",
      });
      expect(host.getDisclosureState().target).toBeUndefined();
      expect(host.getDisclosureState().cursor).toBeUndefined();
    } finally {
      await host.dispose();
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps each agent's window and cursor until that agent is done with it", async () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desktop-cua-agents-"));
    const workerScript = NodePath.join(tmpDir, "mock-worker.cjs");
    NodeFS.writeFileSync(
      workerScript,
      `
const refusals = { 8: "screen_locked", 9: "target_not_found" };
process.on("message", ({ type, id, method, params }) => {
  if (type !== "request") return;
  const reply = (result) => process.send({ type: "response", id, ok: true, result });
  if (method === "dispose") {
    reply({ disposed: true });
    process.exit(0);
  }
  if (method !== "observeWindow") return reply({ status: "delivered" });
  const refusalCode = refusals[params.windowId];
  if (refusalCode) return reply({ status: "refused", refusalCode, message: "", retryable: false });
  const ref = { surface: "desktop", hostId: "desktop-local", targetId: "window:" + params.pid + ":" + params.windowId, controlGeneration: 1, observationRevision: 1, rootId: "s1" };
  reply({
    status: "delivered",
    data: {
      targetRef: ref,
      pid: params.pid,
      windowId: String(params.windowId),
      rootId: "s1",
      elements: [{ opaqueRef: "s1:0", elementIndex: "0", rootId: "s1", fingerprint: { role: "Button", name: "OK" }, isPassword: false, frame: { x: 100, y: 100, width: 100, height: 50 } }],
      coordinateSpace: { imageId: "s1", pixelWidth: 500, pixelHeight: 375, logicalOriginX: 100, logicalOriginY: 100, logicalWidth: 500, logicalHeight: 375, scale: 1, scrollX: 0, scrollY: 0, unit: "pixel" },
      evidence: ref,
    },
  });
});
process.send("ready");
`,
      "utf8",
    );
    const held = new Set<string>();
    const host = trackHost(
      createDesktopCuaHost({
        workerPath: workerScript,
        platform: "win32",
        resolveDisplayScale: () => 1,
        windowHolder: {
          hold: async (windowId) => {
            if (windowId === "4") return false;
            held.add(windowId);
            return true;
          },
          release: (windowId) => held.delete(windowId),
          dispose: () => undefined,
        },
      }),
    );
    const observe = async (threadId: string, windowId: string) => {
      const outcome = await host.observeWindow(Number(windowId), windowId, { threadId });
      if (outcome.status !== "delivered") return undefined;
      // Only an app that could not be woken makes the picture doubtful.
      expect(outcome.data?.warning !== undefined).toBe(windowId === "4");
      return outcome.data?.targetRef;
    };
    const using = () => {
      const { phase, target, cursor, others = [] } = host.getDisclosureState();
      const name = (agent: { target?: typeof target; cursor?: typeof cursor }) =>
        `${agent.target?.threadId}:${agent.target?.windowId}${agent.cursor ? "+cursor" : ""}`;
      return [phase, ...(target ? [name({ target, cursor })] : []), ...others.map(name)];
    };

    const first = await observe("a", "1");
    await host.click({ targetRef: { ...first!, opaqueRef: "s1:0" } });
    await observe("b", "2");
    expect(using()).toEqual(["reading_controls", "b:2", "a:1+cursor"]);

    // A window that could not be read is nobody's.
    await observe("c", "8");
    expect(using()).toEqual(["reading_controls", "b:2", "a:1+cursor"]);
    await observe("c", "9");
    expect(using().slice(1).toSorted()).toEqual(["a:1+cursor", "b:2"]);
    expect([...held]).toEqual(["1", "2"]);

    // The first agent returns to its window, moves on, and the second finishes before it.
    await observe("a", "1");
    expect(using()).toEqual(["reading_controls", "a:1+cursor", "b:2"]);
    await observe("a", "3");
    expect(using()).toEqual(["reading_controls", "a:3", "b:2"]);
    host.endLease("turn_ended", "b");
    expect(using()).toEqual(["reading_controls", "a:3"]);
    expect([...held]).toEqual(["1", "3"]);
    host.endLease("turn_ended", "b");
    expect(using()).toEqual(["reading_controls", "a:3"]);

    // The current agent finishing hands over to the other one, then nobody is left.
    await observe("b", "2");
    host.endLease("turn_ended", "b");
    expect(using()).toEqual(["reading_controls", "a:3"]);
    await observe("a", "4");
    host.endLease("turn_ended", "a");
    expect(using()).toEqual(["stopped"]);
    expect([...held]).toEqual([]);

    // Two agents on one window share its outline, and a takeover pauses everyone.
    await observe("a", "1");
    await observe("b", "1");
    expect(using()).toEqual(["reading_controls", "b:1"]);
    await observe("a", "3");
    host.interruptForHumanTakeover();
    expect(using()).toEqual(["paused_human", "a:3"]);
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  });
});
