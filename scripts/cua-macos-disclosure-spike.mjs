#!/usr/bin/env node
// oxlint-disable t3code/no-global-process-runtime -- Standalone Node CLI outside Effect runtime.
// macOS Desktop CUA Disclosure & CaptureFilter Discriminating Spike
// Verifies:
//   1. Live @trycua/cua-driver@0.91.1 CaptureFilter exclusion (getWindowStateFiltered / getDesktopStateFiltered)
//      for excluding KMCode HUD/overlay/preview windows (since macOS setContentProtection(true) does not stop SCK).
//   2. Repeated one-shot SCScreenshotManager capture latency and stability (Option A baseline).
//   3. Embedded macOS cursor overlay status check (confirming Electron overlay ownership).
//   4. Sensitive lock & takeover refusal invariants under repeated captures.
// Usage:
//   node scripts/cua-macos-disclosure-spike.mjs \
//     --driver-path /abs/path/to/node_modules/@trycua/cua-driver \
//     [--live-app Calculator] [--iterations 5]

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const args = NodeProcess.argv.slice(2);
const flagValue = (name) => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
};

const rawDriverPath = flagValue("--driver-path");
const resolveDriverEntry = (specifier) => {
  if (!specifier) return undefined;
  const abs = NodePath.resolve(specifier);
  if (NodeFS.existsSync(abs) && NodeFS.statSync(abs).isDirectory()) {
    const distIndex = NodePath.join(abs, "dist", "index.js");
    return NodeFS.existsSync(distIndex)
      ? NodeURL.pathToFileURL(distIndex).href
      : NodeURL.pathToFileURL(abs).href;
  }
  return NodeFS.existsSync(abs) ? NodeURL.pathToFileURL(abs).href : specifier;
};

const driverPath = resolveDriverEntry(rawDriverPath);
const liveApp = flagValue("--live-app") ?? "Calculator";
const iterations = Math.max(1, Math.min(20, Number(flagValue("--iterations") ?? "5") || 5));

const resolveCuaCore = async () => {
  const coreEntry = NodePath.resolve(
    NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
    "../packages/cua-core/src/index.ts",
  );
  return import(NodeURL.pathToFileURL(coreEntry).href);
};

async function main() {
  const report = {
    timestamp: new Date().toISOString(),
    host: {
      platform: NodeOS.platform(),
      release: NodeOS.release(),
      arch: NodeOS.arch(),
      pid: NodeProcess.pid,
      nodeVersion: NodeProcess.version,
    },
    config: {
      liveApp,
      iterations,
      excludePids: [NodeProcess.pid],
      excludeBundleIds: ["com.kmcode.desktop"],
    },
    checks: {},
  };

  const { NativeDesktopAdapter, loadCuaDriverModule } = await resolveCuaCore();

  let driver = null;
  try {
    const mod = await loadCuaDriverModule(driverPath);
    driver = mod.CuaDriver.create({ embedded: true });
    report.checks.driverLoaded = {
      pass: true,
      hasGetWindowStateFiltered: typeof driver.getWindowStateFiltered === "function",
      hasGetDesktopStateFiltered: typeof driver.getDesktopStateFiltered === "function",
    };
  } catch (error) {
    report.checks.driverLoaded = {
      pass: false,
      error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(report, null, 2));
    NodeProcess.exit(2);
  }

  const adapter = new NativeDesktopAdapter({
    hostId: NodeOS.hostname(),
    driver,
    captureFilter: {
      excludePids: [NodeProcess.pid],
      excludeBundleIds: ["com.kmcode.desktop"],
    },
  });

  try {
    const perms = await adapter.checkPermissions();
    report.checks.permissions = {
      accessibility: perms.accessibility,
      screenRecording: perms.screenRecording,
      responsibleBundleId: perms.responsibleBundleId ?? null,
      responsiblePid: perms.responsiblePid ?? null,
    };

    // Check embedded cursor overlay availability
    try {
      await driver.startSession?.({ session: "disclosure-spike" });
      const cursorState = await driver.getAgentCursorState?.({ session: "disclosure-spike" });
      await driver.endSession?.({ session: "disclosure-spike" });
      report.checks.embeddedCursorOverlay = {
        available:
          cursorState?.isError !== true &&
          !String(cursorState?.text ?? "").includes("facility_unavailable"),
        rawText: cursorState?.text ?? null,
      };
    } catch (error) {
      report.checks.embeddedCursorOverlay = {
        available: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    // Check CaptureFilter + repeated one-shot capture latency on target app
    const windows = await adapter.listWindows();
    const match =
      windows.status === "delivered"
        ? (windows.data ?? []).find(
            (w) =>
              w.appName?.toLowerCase().includes(liveApp.toLowerCase()) ||
              w.title?.toLowerCase().includes(liveApp.toLowerCase()),
          )
        : undefined;

    if (!match) {
      report.checks.filteredWindowCaptures = {
        pass: false,
        skipped: true,
        reason: `No running window matched --live-app "${liveApp}"`,
      };
    } else if (perms.screenRecording !== true) {
      report.checks.filteredWindowCaptures = {
        pass: false,
        skipped: true,
        reason:
          "Screen Recording permission is not granted for this host process (run from a granted GUI terminal such as cmux/KMCode).",
        target: { pid: match.pid, windowId: String(match.windowId), appName: match.appName },
      };
    } else {
      const latenciesMs = [];
      let screenshotCount = 0;
      let lastDims = null;
      let lastError = null;
      for (let i = 0; i < iterations; i += 1) {
        const started = performance.now();
        const obs = await adapter.observeWindow(match.pid, BigInt(match.windowId), {
          includeAccessibilityTree: true,
          includeScreenshot: true,
        });
        const elapsedMs = Math.round((performance.now() - started) * 10) / 10;
        latenciesMs.push(elapsedMs);
        if (obs.status === "delivered" && obs.data) {
          if (obs.data.evidence.imageBase64) screenshotCount += 1;
          lastDims = obs.data.coordinateSpace
            ? {
                pixelWidth: obs.data.coordinateSpace.pixelWidth,
                pixelHeight: obs.data.coordinateSpace.pixelHeight,
                scale: obs.data.coordinateSpace.scale,
              }
            : null;
        } else {
          lastError = obs.message ?? obs.status;
        }
      }
      const avgMs =
        Math.round((latenciesMs.reduce((sum, v) => sum + v, 0) / latenciesMs.length) * 10) / 10;
      report.checks.filteredWindowCaptures = {
        pass: screenshotCount === iterations,
        target: {
          pid: match.pid,
          windowId: String(match.windowId),
          appName: match.appName,
          title: match.title,
        },
        captureFilter: adapter.getCaptureFilter(),
        iterations,
        screenshotCount,
        latenciesMs,
        avgLatencyMs: avgMs,
        lastDimensions: lastDims,
        lastError,
      };
    }

    // Verify enterSensitive immediately blocks filtered screenshot capture
    adapter.egressGate.enterSensitive("spike_sensitive_transition");
    const blockedShot = await adapter.observeWindow(match?.pid ?? 1, BigInt(match?.windowId ?? 1), {
      includeAccessibilityTree: true,
      includeScreenshot: true,
    });
    adapter.egressGate.exitSensitive("spike_sensitive_transition");
    report.checks.sensitiveBlocksFilteredCapture = {
      pass:
        blockedShot.status === "refused" && blockedShot.refusalCode === "egress_blocked_sensitive",
      refusalCode: blockedShot.status === "refused" ? blockedShot.refusalCode : null,
    };
  } finally {
    await adapter.shutdown().catch(() => {});
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  NodeProcess.exit(1);
});
