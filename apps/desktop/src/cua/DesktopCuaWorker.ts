// oxlint-disable effecttsgo/node-builtin-import -- Standalone Node child-process worker runs outside Effect.

import * as NodePath from "node:path";

import {
  CuaEgressGate,
  refusedOutcome,
  unknownOutcome,
  type CuaActionOutcome,
} from "@kmcode/cua-core/contract";
import {
  NativeDesktopAdapter,
  loadCuaDriverModule,
  normalizeCaptureFilter,
  type CuaDriverCaptureFilter,
  type CuaDriverCaptureFilterInput,
  type CuaDriverLike,
  type CuaDriverModuleFactories,
  type CuaDriverWindowInfo,
  type DesktopObservedElement,
  type DesktopPermissionPreflight,
  type DesktopScrollWindow,
  type DesktopWindowObservation,
  type LoadedCuaDriverModule,
} from "@kmcode/cua-core/desktop";

import type {
  DesktopCuaHealthResult,
  DesktopCuaMethod,
  DesktopCuaMissingPermission,
  DesktopCuaObservedElement,
  DesktopCuaParentMessage,
  DesktopCuaParamsMap,
  DesktopCuaPermissionsResult,
  DesktopCuaResultMap,
  DesktopCuaWindowInfo,
  DesktopCuaWindowObservation,
  DesktopCuaWorkerMessage,
} from "./DesktopCuaProcess.ts";
import {
  CUA_MACOS_HELPER_ENV,
  createMacosFocusGuard,
  createMacosWindowFocusGuard,
  createMacosWindowScroll,
  type DesktopCuaFocusGuard,
  type DesktopCuaWindowFocusGuard,
} from "./MacosCoveredWindow.ts";

const DEFAULT_DRIVER_SPECIFIER = "@trycua/cua-driver";
export const CUA_EXCLUDE_PIDS_ENV = "T3_CUA_EXCLUDE_PIDS";
export const CUA_EXCLUDE_BUNDLE_IDS_ENV = "T3_CUA_EXCLUDE_BUNDLE_IDS";

export function parseCaptureFilterFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): CuaDriverCaptureFilter | undefined {
  const rawPids = env[CUA_EXCLUDE_PIDS_ENV];
  const excludePids: Array<number> = [];
  if (typeof rawPids === "string" && rawPids.trim().length > 0) {
    for (const part of rawPids.split(",")) {
      const trimmed = part.trim();
      if (!/^\d+$/u.test(trimmed)) continue;
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        excludePids.push(parsed);
      }
    }
  }

  const rawBundleIds = env[CUA_EXCLUDE_BUNDLE_IDS_ENV];
  const excludeBundleIds: Array<string> = [];
  if (typeof rawBundleIds === "string" && rawBundleIds.trim().length > 0) {
    for (const part of rawBundleIds.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        excludeBundleIds.push(trimmed);
      }
    }
  }

  return normalizeCaptureFilter({
    excludePids,
    excludeBundleIds,
  });
}

export interface DesktopCuaWorkerRuntimeOptions {
  readonly driverSpecifier?: string | undefined;
  readonly hostId?: string | undefined;
  readonly session?: string | undefined;
  readonly embedded?: boolean | undefined;
  readonly captureFilter?: CuaDriverCaptureFilterInput | undefined;
  readonly scrollWindow?: DesktopScrollWindow | undefined;
  readonly guardFocus?: DesktopCuaFocusGuard | undefined;
  readonly guardWindowFocus?: DesktopCuaWindowFocusGuard | undefined;
  readonly driver?: CuaDriverLike | undefined;
  readonly moduleFactories?: CuaDriverModuleFactories | undefined;
  readonly loadDriver?: ((specifier: string) => Promise<LoadedCuaDriverModule>) | undefined;
}

export interface DesktopCuaWorkerRuntime {
  readonly handleRequest: <M extends DesktopCuaMethod>(
    method: M,
    params: DesktopCuaParamsMap[M],
    options?: {
      readonly signal?: AbortSignal | undefined;
      readonly controlGeneration?: number | undefined;
    },
  ) => Promise<DesktopCuaResultMap[M]>;
  readonly getControlGeneration: () => number;
  readonly dispose: () => Promise<void>;
}

type LoadedDriverState =
  | { readonly state: "ready"; readonly adapter: NativeDesktopAdapter }
  | {
      readonly state: "not_installed";
      readonly specifier: string;
      readonly message: string;
    }
  | {
      readonly state: "unavailable";
      readonly specifier: string;
      readonly message: string;
    };

type DriverState = { readonly state: "unloaded" } | LoadedDriverState;

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return fallback;
}

function isModuleNotFoundError(error: unknown, specifier: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? (error as { readonly code?: unknown }).code : undefined;
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return true;
  const message = errorMessage(error, "").toLowerCase();
  return (
    message.includes("cannot find package") ||
    message.includes("cannot find module") ||
    (message.includes("not found") && message.includes(specifier.toLowerCase()))
  );
}

function sanitizeIpcValue(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  if (Array.isArray(value)) return value.map((item) => sanitizeIpcValue(item));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) {
      out[key] = sanitizeIpcValue(entry);
    }
  }
  return out;
}

function serializeWindowInfo(info: CuaDriverWindowInfo): DesktopCuaWindowInfo {
  return {
    windowId: info.windowId.toString(),
    ...(info.pid !== undefined ? { pid: info.pid } : {}),
    appName: info.appName,
    title: info.title,
    bounds: info.bounds,
    isOnScreen: info.isOnScreen,
    ...(info.zIndex !== undefined ? { zIndex: info.zIndex.toString() } : {}),
    ...(info.layer !== undefined ? { layer: info.layer } : {}),
    ...(info.minimized !== undefined ? { minimized: info.minimized } : {}),
    ...(info.currentSpaceId !== undefined
      ? { currentSpaceId: info.currentSpaceId.toString() }
      : {}),
    ...(info.onCurrentSpace !== undefined ? { onCurrentSpace: info.onCurrentSpace } : {}),
    ...(info.spaceIds !== undefined ? { spaceIds: info.spaceIds.map((id) => id.toString()) } : {}),
    ...(info.kind !== undefined ? { kind: info.kind } : {}),
    ...(info.bundleId !== undefined ? { bundleId: info.bundleId } : {}),
    ...(info.url !== undefined ? { url: info.url } : {}),
    ...(info.elevated !== undefined ? { elevated: info.elevated } : {}),
  };
}

function serializeObservedElement(el: DesktopObservedElement): DesktopCuaObservedElement {
  return {
    opaqueRef: el.opaqueRef,
    elementIndex: el.elementIndex.toString(),
    rootId: el.rootId,
    fingerprint: el.fingerprint,
    isPassword: el.isPassword,
    ...(el.url !== undefined ? { url: el.url } : {}),
    ...(el.frame !== undefined ? { frame: el.frame } : {}),
  };
}

function serializeWindowObservation(obs: DesktopWindowObservation): DesktopCuaWindowObservation {
  return {
    targetRef: obs.targetRef,
    pid: obs.pid,
    windowId: obs.windowId.toString(),
    rootId: obs.rootId,
    ...(obs.appName !== undefined ? { appName: obs.appName } : {}),
    ...(obs.windowTitle !== undefined ? { windowTitle: obs.windowTitle } : {}),
    ...(obs.isFrontmost !== undefined ? { isFrontmost: obs.isFrontmost } : {}),
    elements: obs.elements.map(serializeObservedElement),
    ...(obs.coordinateSpace !== undefined ? { coordinateSpace: obs.coordinateSpace } : {}),
    evidence: {
      ...obs.evidence,
      ...(obs.evidence.raw !== undefined ? { raw: sanitizeIpcValue(obs.evidence.raw) } : {}),
    },
  };
}

function collectMissingPermissions(
  preflight: DesktopPermissionPreflight,
): ReadonlyArray<DesktopCuaMissingPermission> {
  const missing: Array<DesktopCuaMissingPermission> = [];
  if (preflight.accessibility === false) missing.push("accessibility");
  if (preflight.screenRecording === false) missing.push("screen_recording");
  if (preflight.atspi === false) missing.push("atspi");
  return missing;
}

function parseWindowId(rawWindowId: string): bigint | undefined {
  const trimmed = rawWindowId.trim();
  if (!/^-?\d+$/u.test(trimmed)) return undefined;
  try {
    return BigInt(trimmed);
  } catch {
    return undefined;
  }
}

function extractWindowTargetPid(targetId: string): number | undefined {
  const match = /^window:(\d+):/u.exec(targetId);
  if (match?.[1] === undefined) return undefined;
  const pid = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

function unavailableActionOutcome<TData>(
  driverState: Extract<DriverState, { readonly state: "not_installed" | "unavailable" }>,
): CuaActionOutcome<TData> {
  return refusedOutcome("disconnected", driverState.message, {
    nativeStatus: driverState.state,
    details: {
      status: driverState.state,
      driverSpecifier: driverState.specifier,
    },
  });
}

export function createDesktopCuaWorkerRuntime(
  options?: DesktopCuaWorkerRuntimeOptions,
): DesktopCuaWorkerRuntime {
  const specifier = options?.driverSpecifier ?? DEFAULT_DRIVER_SPECIFIER;
  const egressGate = new CuaEgressGate();
  let controlGeneration = 1;
  let driverState: DriverState =
    options?.driver !== undefined
      ? {
          state: "ready",
          adapter: new NativeDesktopAdapter({
            driver: options.driver,
            hostId: options.hostId,
            session: options.session,
            egressGate,
            moduleFactories: options.moduleFactories,
            scrollWindow: options.scrollWindow,
            ...(options.captureFilter !== undefined
              ? { captureFilter: options.captureFilter }
              : {}),
          }),
        }
      : { state: "unloaded" };
  let loadPromise: Promise<LoadedDriverState> | undefined;

  const syncAdapterGeneration = (adapter: NativeDesktopAdapter, targetGeneration: number) => {
    if (targetGeneration > controlGeneration) {
      controlGeneration = targetGeneration;
    }
    while (adapter.getControlGeneration() < controlGeneration) {
      adapter.beginHumanTakeover();
    }
    controlGeneration = adapter.getControlGeneration();
  };

  const ensureDriver = async (): Promise<LoadedDriverState> => {
    if (driverState.state !== "unloaded") {
      if (driverState.state === "ready") {
        syncAdapterGeneration(driverState.adapter, controlGeneration);
      }
      return driverState;
    }
    if (loadPromise !== undefined) return loadPromise;

    const pendingLoad: Promise<LoadedDriverState> = (async (): Promise<LoadedDriverState> => {
      try {
        const loader = options?.loadDriver ?? loadCuaDriverModule;
        const loaded = await loader(specifier);
        const driver = loaded.CuaDriver.create({ embedded: options?.embedded ?? true });
        const adapter = new NativeDesktopAdapter({
          driver,
          hostId: options?.hostId,
          session: options?.session,
          egressGate,
          moduleFactories: loaded,
          scrollWindow: options?.scrollWindow,
          ...(options?.captureFilter !== undefined ? { captureFilter: options.captureFilter } : {}),
        });
        syncAdapterGeneration(adapter, controlGeneration);
        const nextState: LoadedDriverState = { state: "ready", adapter };
        driverState = nextState;
        return nextState;
      } catch (error) {
        const notInstalled = isModuleNotFoundError(error, specifier);
        const message = notInstalled
          ? `Native desktop CUA driver "${specifier}" is not installed`
          : `Failed to initialize native desktop CUA driver "${specifier}": ${errorMessage(error, "unknown error")}`;
        const nextState: LoadedDriverState = {
          state: notInstalled ? "not_installed" : "unavailable",
          specifier,
          message,
        };
        driverState = nextState;
        return nextState;
      }
    })();

    loadPromise = pendingLoad;
    return pendingLoad;
  };

  const dispose = async (): Promise<void> => {
    if (driverState.state === "ready") {
      try {
        await driverState.adapter.shutdown();
      } catch {
        // Best-effort native driver teardown during worker shutdown.
      }
    }
  };

  const handleRequest: DesktopCuaWorkerRuntime["handleRequest"] = async <
    M extends DesktopCuaMethod,
  >(
    method: M,
    params: DesktopCuaParamsMap[M],
    requestOptions?: {
      readonly signal?: AbortSignal | undefined;
      readonly controlGeneration?: number | undefined;
    },
  ): Promise<DesktopCuaResultMap[M]> => {
    if (requestOptions?.controlGeneration !== undefined) {
      if (requestOptions.controlGeneration > controlGeneration) {
        controlGeneration = requestOptions.controlGeneration;
      }
      if (driverState.state === "ready") {
        syncAdapterGeneration(driverState.adapter, controlGeneration);
      }
    }

    const signal = requestOptions?.signal;

    switch (method) {
      case "setSensitiveLock": {
        const p = params as DesktopCuaParamsMap["setSensitiveLock"];
        egressGate.enterSensitive(p.reason ?? "sensitive_interval");
        if (p.bumpControlGeneration === true) {
          controlGeneration += 1;
          if (driverState.state === "ready") {
            syncAdapterGeneration(driverState.adapter, controlGeneration);
          }
        }
        return {
          locked: egressGate.isSensitive(),
          controlGeneration,
          egressState: egressGate.getState(),
        } as DesktopCuaResultMap[M];
      }

      case "clearSensitiveLock": {
        const p = params as DesktopCuaParamsMap["clearSensitiveLock"];
        egressGate.exitSensitive(p.reason);
        if (p.bumpControlGeneration === true) {
          controlGeneration += 1;
          if (driverState.state === "ready") {
            syncAdapterGeneration(driverState.adapter, controlGeneration);
          }
        }
        return {
          locked: egressGate.isSensitive(),
          controlGeneration,
          egressState: egressGate.getState(),
        } as DesktopCuaResultMap[M];
      }

      case "dispose": {
        await dispose();
        return { disposed: true } as DesktopCuaResultMap[M];
      }

      case "permissions": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          const diagnostic: DesktopCuaPermissionsResult = {
            status: state.state,
            driverSpecifier: state.specifier,
            message: state.message,
          };
          return diagnostic as DesktopCuaResultMap[M];
        }

        try {
          const preflight = await state.adapter.checkPermissions(signal);
          const missingPermissions = collectMissingPermissions(preflight);
          const diagnostic: DesktopCuaPermissionsResult = {
            status: missingPermissions.length > 0 ? "permission_required" : "ready",
            preflight: sanitizeIpcValue(preflight) as DesktopPermissionPreflight,
            missingPermissions,
            driverSpecifier: specifier,
            ...(missingPermissions.length > 0
              ? { message: `Missing OS desktop permissions: ${missingPermissions.join(", ")}` }
              : {}),
          };
          return diagnostic as DesktopCuaResultMap[M];
        } catch (error) {
          const diagnostic: DesktopCuaPermissionsResult = {
            status: "unavailable",
            driverSpecifier: specifier,
            message: `Desktop permission preflight failed: ${errorMessage(error, "unknown error")}`,
          };
          return diagnostic as DesktopCuaResultMap[M];
        }
      }

      case "health": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          const report: DesktopCuaHealthResult = {
            status: state.state,
            text: state.message,
            message: state.message,
            controlGeneration,
            observationRevision: 0,
            egressState: egressGate.getState(),
          };
          return report as DesktopCuaResultMap[M];
        }

        try {
          const health = await state.adapter.healthReport(signal);
          const report: DesktopCuaHealthResult = {
            status: "ready",
            text: health.text,
            ...(health.structured !== undefined
              ? { structured: sanitizeIpcValue(health.structured) as Record<string, unknown> }
              : {}),
            controlGeneration: state.adapter.getControlGeneration(),
            observationRevision: state.adapter.getObservationRevision(),
            egressState: egressGate.getState(),
          };
          return report as DesktopCuaResultMap[M];
        } catch (error) {
          const msg = `Desktop health check failed: ${errorMessage(error, "unknown error")}`;
          const report: DesktopCuaHealthResult = {
            status: "unavailable",
            text: msg,
            message: msg,
            controlGeneration: state.adapter.getControlGeneration(),
            observationRevision: state.adapter.getObservationRevision(),
            egressState: egressGate.getState(),
          };
          return report as DesktopCuaResultMap[M];
        }
      }

      case "listApps": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        try {
          const outcome = await state.adapter.listApps(signal);
          return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
        } catch (error) {
          return unknownOutcome(
            "driver_error",
            `listApps failed: ${errorMessage(error, "driver error")}`,
          ) as DesktopCuaResultMap[M];
        }
      }

      case "listWindows": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        const p = params as DesktopCuaParamsMap["listWindows"];
        try {
          const outcome = await state.adapter.listWindows({
            ...(p.pid !== undefined ? { pid: p.pid } : {}),
            ...(signal !== undefined ? { signal } : {}),
          });
          if (outcome.status === "delivered" && outcome.data !== undefined) {
            const serialized: DesktopCuaResultMap["listWindows"] = {
              ...outcome,
              data: outcome.data.map(serializeWindowInfo),
            };
            return serialized as unknown as DesktopCuaResultMap[M];
          }
          return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
        } catch (error) {
          return unknownOutcome(
            "driver_error",
            `listWindows failed: ${errorMessage(error, "driver error")}`,
          ) as DesktopCuaResultMap[M];
        }
      }

      case "observeWindow": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        const p = params as DesktopCuaParamsMap["observeWindow"];
        const windowId = parseWindowId(p.windowId);
        if (windowId === undefined) {
          return refusedOutcome(
            "invalid_argument",
            `Invalid windowId "${p.windowId}": expected integer string`,
          ) as DesktopCuaResultMap[M];
        }
        try {
          const outcome = await state.adapter.observeWindow(p.pid, windowId, {
            ...(p.includeAccessibilityTree !== undefined
              ? { includeAccessibilityTree: p.includeAccessibilityTree }
              : {}),
            ...(p.includeScreenshot !== undefined
              ? { includeScreenshot: p.includeScreenshot }
              : {}),
            ...(signal !== undefined ? { signal } : {}),
          });
          if (outcome.status === "delivered" && outcome.data !== undefined) {
            const serialized: DesktopCuaResultMap["observeWindow"] = {
              ...outcome,
              data: serializeWindowObservation(outcome.data),
            };
            return serialized as unknown as DesktopCuaResultMap[M];
          }
          return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
        } catch (error) {
          return unknownOutcome(
            "driver_error",
            `observeWindow failed: ${errorMessage(error, "driver error")}`,
          ) as DesktopCuaResultMap[M];
        }
      }

      case "click": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        const p = params as DesktopCuaParamsMap["click"];
        const ctx = {
          expectedControlGeneration: p.expectedControlGeneration,
          ...(p.expectedObservationRevision !== undefined
            ? { expectedObservationRevision: p.expectedObservationRevision }
            : {}),
          ...(signal !== undefined ? { signal } : {}),
        };
        const targetPid = extractWindowTargetPid(p.targetRef.targetId);
        const endGuard =
          p.deliveryMode === "foreground" || targetPid === undefined
            ? undefined
            : await options?.guardWindowFocus?.(targetPid);
        try {
          const outcome =
            p.mode === "coordinates"
              ? await state.adapter.clickCoordinates(p.targetRef, p.point, ctx, {
                  ...(p.unit !== undefined ? { unit: p.unit } : {}),
                  ...(p.deliveryMode !== undefined ? { deliveryMode: p.deliveryMode } : {}),
                })
              : await state.adapter.clickElement(p.targetRef, ctx, {
                  ...(p.deliveryMode !== undefined ? { deliveryMode: p.deliveryMode } : {}),
                  ...(p.verifyLiveState !== undefined
                    ? { verifyLiveState: p.verifyLiveState }
                    : {}),
                });
          return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
        } catch (error) {
          if (signal?.aborted) {
            return unknownOutcome(
              "aborted_in_flight",
              `click aborted: ${errorMessage(signal.reason ?? error, "aborted")}`,
            ) as DesktopCuaResultMap[M];
          }
          return unknownOutcome(
            "driver_error",
            `click failed: ${errorMessage(error, "driver error")}`,
          ) as DesktopCuaResultMap[M];
        } finally {
          endGuard?.();
        }
      }

      case "typeText": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        const p = params as DesktopCuaParamsMap["typeText"];
        const targetPid = extractWindowTargetPid(p.targetRef.targetId);
        const endGuard =
          targetPid === undefined ? undefined : await options?.guardWindowFocus?.(targetPid);
        try {
          const outcome = await state.adapter.typeText(
            p.targetRef,
            p.text,
            {
              expectedControlGeneration: p.expectedControlGeneration,
              ...(p.expectedObservationRevision !== undefined
                ? { expectedObservationRevision: p.expectedObservationRevision }
                : {}),
              ...(signal !== undefined ? { signal } : {}),
            },
            p.isSecret !== undefined ? { isSecret: p.isSecret } : {},
          );
          return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
        } catch (error) {
          if (signal?.aborted) {
            return unknownOutcome(
              "aborted_in_flight",
              `typeText aborted: ${errorMessage(signal.reason ?? error, "aborted")}`,
            ) as DesktopCuaResultMap[M];
          }
          return unknownOutcome(
            "driver_error",
            `typeText failed: ${errorMessage(error, "driver error")}`,
          ) as DesktopCuaResultMap[M];
        } finally {
          endGuard?.();
        }
      }

      case "pressKey": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        const p = params as DesktopCuaParamsMap["pressKey"];
        const targetPid = extractWindowTargetPid(p.targetRef.targetId);
        const endGuard =
          targetPid === undefined ? undefined : await options?.guardWindowFocus?.(targetPid);
        try {
          const outcome = await state.adapter.pressKey(
            p.targetRef,
            p.key,
            {
              expectedControlGeneration: p.expectedControlGeneration,
              ...(p.expectedObservationRevision !== undefined
                ? { expectedObservationRevision: p.expectedObservationRevision }
                : {}),
              ...(signal !== undefined ? { signal } : {}),
            },
            p.modifiers,
          );
          return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
        } catch (error) {
          if (signal?.aborted) {
            return unknownOutcome(
              "aborted_in_flight",
              `pressKey aborted: ${errorMessage(signal.reason ?? error, "aborted")}`,
            ) as DesktopCuaResultMap[M];
          }
          return unknownOutcome(
            "driver_error",
            `pressKey failed: ${errorMessage(error, "driver error")}`,
          ) as DesktopCuaResultMap[M];
        } finally {
          endGuard?.();
        }
      }

      case "scroll": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        const p = params as DesktopCuaParamsMap["scroll"];
        const outcome = await state.adapter.scroll(p.targetRef, p.scroll, {
          expectedControlGeneration: p.expectedControlGeneration,
          ...(p.expectedObservationRevision !== undefined
            ? { expectedObservationRevision: p.expectedObservationRevision }
            : {}),
          ...(signal !== undefined ? { signal } : {}),
        });
        return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
      }

      case "launchApp": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        const p = params as DesktopCuaParamsMap["launchApp"];
        const endGuard =
          p.deliveryMode === "foreground" ? undefined : await options?.guardFocus?.(p.launch);
        try {
          const outcome = await state.adapter.launchApp(
            p.launch,
            {
              expectedControlGeneration: p.expectedControlGeneration,
              ...(signal !== undefined ? { signal } : {}),
            },
            { deliveryMode: p.deliveryMode },
          );
          return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
        } finally {
          endGuard?.();
        }
      }

      case "invokeMenu": {
        const state = await ensureDriver();
        if (state.state !== "ready") {
          return unavailableActionOutcome(state) as DesktopCuaResultMap[M];
        }
        const p = params as DesktopCuaParamsMap["invokeMenu"];
        const targetPid = extractWindowTargetPid(p.targetRef.targetId);
        const endGuard =
          p.deliveryMode === "foreground" || targetPid === undefined
            ? undefined
            : await options?.guardWindowFocus?.(targetPid);
        try {
          const outcome = await state.adapter.invokeMenu(
            p.targetRef,
            p.path,
            {
              expectedControlGeneration: p.expectedControlGeneration,
              ...(p.expectedObservationRevision !== undefined
                ? { expectedObservationRevision: p.expectedObservationRevision }
                : {}),
              ...(signal !== undefined ? { signal } : {}),
            },
            p.deliveryMode !== undefined ? { deliveryMode: p.deliveryMode } : {},
          );
          return sanitizeIpcValue(outcome) as DesktopCuaResultMap[M];
        } catch (error) {
          if (signal?.aborted) {
            return unknownOutcome(
              "aborted_in_flight",
              `invokeMenu aborted: ${errorMessage(signal.reason ?? error, "aborted")}`,
            ) as DesktopCuaResultMap[M];
          }
          return unknownOutcome(
            "driver_error",
            `invokeMenu failed: ${errorMessage(error, "driver error")}`,
          ) as DesktopCuaResultMap[M];
        } finally {
          endGuard?.();
        }
      }
    }
  };

  return {
    handleRequest,
    getControlGeneration: () =>
      driverState.state === "ready"
        ? driverState.adapter.getControlGeneration()
        : controlGeneration,
    dispose,
  };
}

function sendIpcMessage(message: DesktopCuaWorkerMessage, onSent?: () => void): void {
  if (typeof process.send !== "function" || !process.connected) {
    onSent?.();
    return;
  }
  try {
    process.send(message, () => {
      onSent?.();
    });
  } catch {
    onSent?.();
  }
}

function isParentMessage(raw: unknown): raw is DesktopCuaParentMessage {
  if (typeof raw !== "object" || raw === null) return false;
  const candidate = raw as { readonly type?: unknown; readonly id?: unknown };
  return (
    (candidate.type === "request" || candidate.type === "cancel") &&
    typeof candidate.id === "string"
  );
}

export function attachDesktopCuaWorkerIpc(runtime: DesktopCuaWorkerRuntime): () => void {
  const activeControllers = new Map<string, AbortController>();
  let shuttingDown = false;

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const controller of activeControllers.values()) {
      controller.abort(new Error("Desktop CUA worker shutting down"));
    }
    activeControllers.clear();
    void runtime.dispose().finally(() => process.exit(0));
  };

  const onMessage = (rawMessage: unknown) => {
    if (!isParentMessage(rawMessage)) return;

    if (rawMessage.type === "cancel") {
      const controller = activeControllers.get(rawMessage.id);
      if (controller !== undefined) {
        controller.abort(new Error(rawMessage.reason ?? "Cancelled by host"));
      }
      return;
    }

    const controller = new AbortController();
    activeControllers.set(rawMessage.id, controller);

    void runtime
      .handleRequest(rawMessage.method, rawMessage.params, {
        signal: controller.signal,
        controlGeneration: rawMessage.controlGeneration,
      })
      .then(
        (result) => {
          activeControllers.delete(rawMessage.id);
          const shouldExit = rawMessage.method === "dispose";
          if (shouldExit) shuttingDown = true;
          sendIpcMessage(
            {
              type: "response",
              id: rawMessage.id,
              ok: true,
              result: sanitizeIpcValue(result),
            },
            shouldExit ? () => process.exit(0) : undefined,
          );
        },
        (error: unknown) => {
          activeControllers.delete(rawMessage.id);
          sendIpcMessage({
            type: "response",
            id: rawMessage.id,
            ok: false,
            errorCode: "worker_error",
            message: errorMessage(error, "Unhandled desktop CUA worker error"),
          });
        },
      );
  };

  process.on("message", onMessage);
  process.once("disconnect", shutdown);
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  sendIpcMessage("ready");

  return () => {
    process.off("message", onMessage);
    process.off("disconnect", shutdown);
    process.off("SIGTERM", shutdown);
    process.off("SIGINT", shutdown);
  };
}

function isDirectWorkerEntry(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const base = NodePath.basename(entry);
  return (
    base === "DesktopCuaWorker.ts" ||
    base === "DesktopCuaWorker.cjs" ||
    base === "DesktopCuaWorker.js"
  );
}

if (process.argv[2] === "serve" && isDirectWorkerEntry()) {
  const driverSpecifier = process.env.T3_CUA_DRIVER_SPECIFIER?.trim();
  const captureFilter = parseCaptureFilterFromEnv(process.env);
  const macosHelperPath = process.env[CUA_MACOS_HELPER_ENV];
  attachDesktopCuaWorkerIpc(
    createDesktopCuaWorkerRuntime({
      ...(driverSpecifier ? { driverSpecifier } : {}),
      ...(captureFilter !== undefined ? { captureFilter } : {}),
      ...(macosHelperPath
        ? {
            scrollWindow: createMacosWindowScroll(macosHelperPath),
            guardFocus: createMacosFocusGuard(macosHelperPath),
            guardWindowFocus: createMacosWindowFocusGuard(macosHelperPath),
          }
        : {}),
    }),
  );
}
