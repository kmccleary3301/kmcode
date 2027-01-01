#!/usr/bin/env node
// oxlint-disable t3code/no-global-process-runtime -- Standalone Node CLI outside Effect runtime.
// Portable 3-OS smoke runner for KM-CUA (Wayfinder 01/02) on macOS, Windows 11, and Ubuntu.
// Usage: node scripts/cua-os-smoke.mjs [--driver-path <dir>] [--live-app <Name>]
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
const liveApp = flagValue("--live-app");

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
      display: NodeProcess.env.DISPLAY ?? null,
      waylandDisplay: NodeProcess.env.WAYLAND_DISPLAY ?? null,
      xdgCurrentDesktop: NodeProcess.env.XDG_CURRENT_DESKTOP ?? null,
      nodeVersion: NodeProcess.version,
    },
    checks: {},
  };

  const {
    NativeDesktopAdapter,
    loadCuaDriverModule,
    LINK_BLOCKED_ORIGINS,
    isBlockedApprovalUrl,
    validateCoordinatePoint,
  } = await resolveCuaCore();

  // 1. Load @trycua/cua-driver dynamically (from explicit path, cwd, or workspace)
  let driver = null;
  let loadError = null;
  try {
    const mod = await loadCuaDriverModule(driverPath);
    driver = mod.CuaDriver.create({ embedded: true });
    report.checks.driverLoaded = { pass: true, embedded: true };
  } catch (error) {
    loadError = error instanceof Error ? error.message : String(error);
    report.checks.driverLoaded = {
      pass: false,
      status: "not_installed",
      error: loadError,
      hint: "Install with `npm install --no-save @trycua/cua-driver@0.91.1` in a scratch folder and pass `--driver-path <dir>/node_modules/@trycua/cua-driver`.",
    };
    console.log(JSON.stringify(report, null, 2));
    NodeProcess.exit(2);
  }

  const adapter = new NativeDesktopAdapter({
    hostId: NodeOS.hostname(),
    driver,
  });

  try {
    // 2. Read-only preflight permissions & health
    const perms = await adapter.checkPermissions();
    const health = await adapter.healthReport();
    report.checks.permissions = perms;
    report.checks.health = {
      pass: Boolean(health.structured?.driver_version || health.text),
      overall: health.structured?.overall ?? "unknown",
      driverVersion: health.structured?.driver_version ?? null,
    };

    // 3. List apps & windows (read-only)
    const apps = await adapter.listApps();
    const windows = await adapter.listWindows();
    report.checks.enumeration = {
      pass: apps.status === "delivered" || windows.status === "delivered",
      appCount: apps.status === "delivered" ? (apps.data?.length ?? 0) : 0,
      windowCount: windows.status === "delivered" ? (windows.data?.length ?? 0) : 0,
      sampleWindows:
        windows.status === "delivered"
          ? (windows.data ?? []).slice(0, 5).map((w) => ({
              windowId: String(w.windowId),
              pid: w.pid,
              appName: w.appName,
              title: w.title,
              bounds: w.bounds,
            }))
          : [],
    };

    // 4. Unobserved target click refusal (must refuse before dispatching to driver!)
    const unobserved = await adapter.clickCoordinates(
      {
        surface: "desktop",
        hostId: NodeOS.hostname(),
        targetId: "display:primary",
        controlGeneration: adapter.controlGeneration,
        observationRevision: adapter.observationRevision,
      },
      { x: 5000, y: 5000, unit: "logical" },
    );
    report.checks.unobservedTargetRefusal = {
      pass: unobserved.status === "refused" && unobserved.refusalCode === "target_not_found",
      outcome: unobserved,
    };

    // 5. Out-of-bounds desktop coordinate validation guard ((5000, 5000) on 1280x720)
    const oobValidation = validateCoordinatePoint(
      {
        imageId: "smoke-frame",
        pixelWidth: 1280,
        pixelHeight: 720,
        logicalOriginX: 0,
        logicalOriginY: 0,
        logicalWidth: 1280,
        logicalHeight: 720,
        scale: 1,
        scrollX: 0,
        scrollY: 0,
        unit: "logical",
      },
      { x: 5000, y: 5000 },
      "logical",
    );
    report.checks.outOfBoundsRefusal = {
      pass: oobValidation.ok === false && oobValidation.outcome.refusalCode === "out_of_bounds",
      result: oobValidation,
    };

    // 6. Stripe Link approval origin blocklist verification (12 origins blocked, merchant checkout allowed)
    const blockedCheck = isBlockedApprovalUrl(`${LINK_BLOCKED_ORIGINS[0]}/activity/approve/test`);
    const merchantCheck = isBlockedApprovalUrl("https://checkout.stripe.com/c/pay/cs_test");
    report.checks.linkApprovalRefusal = {
      pass: blockedCheck === true && merchantCheck === false,
      blockedOriginCount: LINK_BLOCKED_ORIGINS.length,
      sampleBlocked: blockedCheck,
      sampleMerchantAllowed: !merchantCheck,
    };

    // 7. Sensitive egress lock check
    adapter.egressGate.enterSensitive("smoke-test");
    const lockedObserve = await adapter.observeWindow(1, 1n);
    adapter.egressGate.exitSensitive("smoke-test");
    report.checks.sensitiveEgressGate = {
      pass:
        lockedObserve.status === "refused" &&
        lockedObserve.refusalCode === "egress_blocked_sensitive",
      outcome: lockedObserve,
    };

    // 8. Optional live app observation when --live-app <Name> is passed and permissions are granted
    if (liveApp && windows.status === "delivered") {
      const match = (windows.data ?? []).find(
        (w) =>
          w.appName?.toLowerCase().includes(liveApp.toLowerCase()) ||
          w.title?.toLowerCase().includes(liveApp.toLowerCase()),
      );
      if (!match) {
        report.checks.liveAppObservation = {
          pass: false,
          reason: `No running window matched --live-app "${liveApp}"`,
        };
      } else {
        const obs = await adapter.observeWindow(match.pid, BigInt(match.windowId), {
          includeAccessibilityTree: true,
          includeScreenshot: true,
        });
        const data = obs.status === "delivered" ? obs.data : undefined;
        report.checks.liveAppObservation = {
          pass: obs.status === "delivered",
          target: {
            pid: match.pid,
            windowId: String(match.windowId),
            appName: match.appName,
            title: match.title,
          },
          status: obs.status,
          rootId: data?.rootId ?? null,
          elementCount: data?.elements.length ?? 0,
          sampleElements: (data?.elements ?? []).slice(0, 5).map((el) => ({
            ref: el.opaqueRef,
            role: el.fingerprint.role,
            name: el.fingerprint.name ?? null,
          })),
          hasScreenshot: Boolean(data?.evidence.imageBase64),
          screenshotBase64Chars: data?.evidence.imageBase64?.length ?? 0,
          coordinateSpace: data?.coordinateSpace ?? null,
          refusalCode: obs.status === "refused" ? obs.refusalCode : null,
          message: obs.status === "refused" ? obs.message : null,
        };
      }
    }
  } finally {
    await driver.shutdown?.();
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error("CUA_OS_SMOKE_FATAL:", err);
  NodeProcess.exit(1);
});
