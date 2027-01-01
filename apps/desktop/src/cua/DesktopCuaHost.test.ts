// oxlint-disable effecttsgo/node-builtin-import -- Subprocess integration tests stage temporary worker scripts and verify PID teardown.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { createDesktopCuaHost, type DesktopCuaHost } from "./DesktopCuaHost.ts";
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
} from ${JSON.stringify(workerModuleUrl)};

const shiftFlagPath = process.env.TEST_SHIFT_FLAG_PATH;
const slowStartedPath = process.env.TEST_SLOW_STARTED_PATH;
const slowAbortedPath = process.env.TEST_SLOW_ABORTED_PATH;
const permissionsMode = process.env.TEST_PERMISSIONS_MODE ?? "granted";
const clickLog = [];
const abortLog = [];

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
      windowBounds: { x: 0, y: 0, width: 1280, height: 720 },
      screenshotWidth: 1280,
      screenshotHeight: 720,
      screenshotScale: 1,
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
        },
        {
          elementIndex: 19n,
          role: "button",
          depth: 2,
          elementToken: "slot-19",
          automationId: "calc-equals",
          label: "Equals",
          enabled: true,
        },
      ],
    };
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
    return { text: "pressed " + String(input.key ?? ""), action: { effect: "confirmed" } };
  },

  async invokeMenu(input) {
    return {
      text: "invoked " + (Array.isArray(input.path) ? input.path.join(" > ") : ""),
      action: { effect: "confirmed" },
    };
  },
};

attachDesktopCuaWorkerIpc(createDesktopCuaWorkerRuntime({ driver: fakeDriver }));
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
});
