// oxlint-disable effecttsgo/node-builtin-import -- Loopback bridge integration tests send raw HTTP requests over node:http.

import * as NodeHttp from "node:http";

import { deliveredOutcome, type CuaTargetRef } from "@kmcode/cua-core/contract";
import { describe, expect, it } from "@effect/vitest";
import type { DesktopCuaLivePreviewEvent } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopCuaBridgeServer from "./DesktopCuaBridgeServer.ts";
import type { DesktopCuaDisclosurePlatform } from "./DesktopCuaDisclosure.ts";
import type { DesktopCuaDisclosureState, DesktopCuaHost } from "./DesktopCuaHost.ts";
import {
  SC_STREAM_ERROR_USER_STOPPED,
  type DesktopLivePreviewSessionBinding,
  type DesktopLivePreviewStreamCallbacks,
  type DesktopLivePreviewTransport,
} from "./DesktopLivePreviewStream.ts";

interface HttpTestResponse {
  readonly statusCode: number;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: string;
  readonly json: unknown;
}

function sendHttpRequest(options: {
  readonly url: string;
  readonly path?: string | undefined;
  readonly method?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: string | undefined;
}): Promise<HttpTestResponse> {
  const endpoint = new URL(
    options.path ?? DesktopCuaBridgeServer.DESKTOP_CUA_BRIDGE_RPC_PATH,
    options.url,
  );
  const bodyBuffer = options.body !== undefined ? Buffer.from(options.body, "utf8") : undefined;

  return new Promise<HttpTestResponse>((resolve, reject) => {
    const req = NodeHttp.request(
      endpoint,
      {
        method: options.method ?? "POST",
        headers: {
          ...(bodyBuffer !== undefined
            ? {
                "Content-Type": "application/json",
                "Content-Length": String(bodyBuffer.byteLength),
              }
            : {}),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Array<Buffer> = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
        });
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          let json: unknown;
          try {
            json = body.length > 0 ? JSON.parse(body) : undefined;
          } catch {
            json = undefined;
          }
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json,
          });
        });
      },
    );

    req.on("error", reject);
    if (bodyBuffer !== undefined) {
      req.end(bodyBuffer);
    } else {
      req.end();
    }
  });
}

function makeFakeDesktopCuaHost() {
  let controlGeneration = 1;
  let pausedForHumanTakeover = false;
  let disposed = false;
  let disposeCount = 0;
  const sensitiveReasons = new Set<string>();
  const calls: Array<{ readonly method: string; readonly args: unknown }> = [];
  const disclosureListeners = new Set<(state: DesktopCuaDisclosureState) => void>();
  let disclosureState: DesktopCuaDisclosureState = {
    phase: "idle",
    active: false,
    controlGeneration,
    sensitiveReasons: [],
    updatedAtMs: 1_000,
  };

  const emitDisclosure = (next: Partial<DesktopCuaDisclosureState>) => {
    disclosureState = {
      ...disclosureState,
      ...next,
      controlGeneration,
      sensitiveReasons: [...sensitiveReasons],
      updatedAtMs: disclosureState.updatedAtMs + 1,
    };
    for (const listener of Array.from(disclosureListeners)) {
      listener(disclosureState);
    }
  };

  const egressState = () => ({
    sensitiveReasons: [...sensitiveReasons],
    secretTainted: false,
    recordingSuppressed: sensitiveReasons.size > 0,
  });

  const host: DesktopCuaHost = {
    get workerAlive() {
      return !disposed;
    },
    get workerPid() {
      return disposed ? undefined : 9999;
    },
    get disposed() {
      return disposed;
    },
    get pausedForHumanTakeover() {
      return pausedForHumanTakeover;
    },
    getControlGeneration: () => controlGeneration,
    getDisclosureState: () => {
      calls.push({ method: "getDisclosureState", args: {} });
      return disclosureState;
    },
    subscribeDisclosure: (listener) => {
      disclosureListeners.add(listener);
      return () => {
        disclosureListeners.delete(listener);
      };
    },
    endLease: (reason) => {
      calls.push({ method: "endLease", args: { reason } });
      emitDisclosure({
        phase: "stopped",
        active: false,
        target: undefined,
        cursor: undefined,
        lastReason: reason ?? "lease_ended",
      });
      return disclosureState;
    },
    locateWindow: async () => ({ status: "unknown" }),
    setDisclosureTargetActive: () => undefined,

    preflight: async () => {
      calls.push({ method: "preflight", args: {} });
      return {
        platform: "darwin",
        status: "ready",
        available: true,
        workerAlive: true,
        pausedForHumanTakeover,
        controlGeneration,
        permissions: {
          accessibility: true,
          screenRecording: true,
          x11: null,
          wayland: null,
          atspi: null,
        },
        responsibleIdentity: {
          bundleId: "com.kmcode.desktop",
          pid: 4242,
        },
        missingPermissions: [],
        driverSpecifier: "@trycua/cua-driver",
        rawText: "permissions ok",
      };
    },

    health: async () => {
      calls.push({ method: "health", args: {} });
      return {
        status: "ready",
        text: "healthy",
        controlGeneration,
        observationRevision: 2,
        egressState: egressState(),
      };
    },

    listApps: async () => {
      calls.push({ method: "listApps", args: {} });
      return deliveredOutcome({
        data: [
          {
            pid: 101,
            name: "Calculator",
            running: true,
            active: true,
            bundleId: "com.apple.calculator",
          },
        ],
        nativeStatus: "ok",
      });
    },

    listWindows: async (opts) => {
      calls.push({ method: "listWindows", args: { pid: opts?.pid } });
      return deliveredOutcome({
        data: [
          {
            windowId: "77",
            pid: opts?.pid ?? 101,
            appName: "Calculator",
            title: "Calculator",
            bounds: { x: 0, y: 0, width: 800, height: 600 },
            isOnScreen: true,
          },
        ],
        nativeStatus: "ok",
      });
    },

    observeWindow: async (pid, windowId, opts) => {
      calls.push({
        method: "observeWindow",
        args: {
          pid,
          windowId: String(windowId),
          includeAccessibilityTree: opts?.includeAccessibilityTree,
          includeScreenshot: opts?.includeScreenshot,
        },
      });
      const previous = disclosureState.target;
      emitDisclosure({
        phase: opts?.includeScreenshot === true ? "seeing" : "reading_controls",
        active: true,
        others:
          previous !== undefined && previous.threadId !== opts?.threadId
            ? [{ target: previous }]
            : [],
        target: {
          pid,
          windowId: String(windowId),
          appName: "Calculator",
          windowTitle: "Calculator",
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          threadId: opts?.threadId,
        },
      });
      const targetRef: CuaTargetRef = {
        surface: "desktop",
        hostId: "desktop-local",
        targetId: `window:${pid}:${String(windowId)}`,
        controlGeneration,
        observationRevision: 1,
        rootId: "root-77",
      };
      return deliveredOutcome({
        data: {
          targetRef,
          pid,
          windowId: String(windowId),
          rootId: "root-77",
          appName: "Calculator",
          windowTitle: "Calculator",
          elements: [
            {
              opaqueRef: "btn-eq",
              elementIndex: "1",
              rootId: "root-77",
              fingerprint: { role: "AXButton", name: "Equals", enabled: true },
              isPassword: false,
            },
          ],
          evidence: {
            surface: "desktop",
            hostId: "desktop-local",
            targetId: targetRef.targetId,
            controlGeneration,
            observationRevision: 1,
            rootId: "root-77",
            text: "AXWindow Calculator",
          },
        },
        nativeStatus: "observed",
      });
    },

    click: async (input) => {
      calls.push({ method: "click", args: input });
      return deliveredOutcome({
        data: { effect: "confirmed", summary: "Clicked over bridge" },
        nativeStatus: "confirmed",
      });
    },

    typeText: async (targetRef, text, opts) => {
      calls.push({ method: "typeText", args: { targetRef, text, isSecret: opts?.isSecret } });
      return deliveredOutcome({
        data: { text: "Typed", action: { effect: "confirmed", summary: "Typed" } },
        nativeStatus: "confirmed",
      });
    },

    pressKey: async (targetRef, key, opts) => {
      calls.push({ method: "pressKey", args: { targetRef, key, modifiers: opts?.modifiers } });
      return deliveredOutcome({
        data: { text: "Pressed", action: { effect: "confirmed", summary: "Pressed" } },
        nativeStatus: "confirmed",
      });
    },

    scroll: async (targetRef, scroll) => {
      calls.push({ method: "scroll", args: { targetRef, scroll } });
      return deliveredOutcome({ data: { text: "Scrolled" }, nativeStatus: "confirmed" });
    },

    launchApp: async (targetRef, launch, opts) => {
      calls.push({
        method: "launchApp",
        args: { targetRef, launch, deliveryMode: opts?.deliveryMode },
      });
      return deliveredOutcome({
        data: { pid: 101, active: false, windows: [] },
        nativeStatus: "launched",
      });
    },

    invokeMenu: async (targetRef, path, opts) => {
      calls.push({
        method: "invokeMenu",
        args: { targetRef, path, deliveryMode: opts?.deliveryMode },
      });
      return deliveredOutcome({
        data: { text: "Menu invoked", action: { effect: "confirmed", summary: "Menu invoked" } },
        nativeStatus: "confirmed",
      });
    },

    setSensitiveLock: async (reason = "sensitive_interval") => {
      calls.push({ method: "setSensitiveLock", args: { reason } });
      sensitiveReasons.add(reason);
      return { locked: true, controlGeneration, egressState: egressState() };
    },

    clearSensitiveLock: async (reason) => {
      calls.push({ method: "clearSensitiveLock", args: { reason } });
      if (reason === undefined) sensitiveReasons.clear();
      else sensitiveReasons.delete(reason);
      return {
        locked: sensitiveReasons.size > 0,
        controlGeneration,
        egressState: egressState(),
      };
    },

    interruptForHumanTakeover: (opts) => {
      calls.push({ method: "interruptForHumanTakeover", args: opts });
      controlGeneration += 1;
      pausedForHumanTakeover = true;
      if (opts?.sensitive === true) sensitiveReasons.add("human_takeover");
      return {
        controlGeneration,
        paused: true,
        cancelledRequests: 1,
        reason: opts?.reason ?? "human_takeover",
      };
    },

    resumeAfterHumanTakeover: async () => {
      calls.push({ method: "resumeAfterHumanTakeover", args: {} });
      pausedForHumanTakeover = false;
      sensitiveReasons.delete("human_takeover");
      controlGeneration += 1;
      return { controlGeneration, paused: false };
    },

    dispose: async () => {
      disposed = true;
      disposeCount += 1;
    },
  };

  return {
    host,
    calls,
    getDisposeCount: () => disposeCount,
  };
}

type SimplePowerEventName =
  | "lock-screen"
  | "unlock-screen"
  | "on-ac"
  | "on-battery"
  | "suspend"
  | "resume";

function makeFakePowerMonitor() {
  const listeners = new Map<SimplePowerEventName, Set<() => void>>();

  const service = ElectronPowerMonitor.ElectronPowerMonitor.of({
    isOnBatteryPower: Effect.succeed(false),
    getSystemIdleTime: Effect.succeed(0),
    getSystemIdleState: () => Effect.succeed("active"),
    getCurrentThermalState: Effect.succeed("nominal"),
    onSimpleEvent: (eventName, listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let set = listeners.get(eventName);
          if (set === undefined) {
            set = new Set();
            listeners.set(eventName, set);
          }
          set.add(listener);
        }),
        () =>
          Effect.sync(() => {
            listeners.get(eventName)?.delete(listener);
          }),
      ).pipe(Effect.asVoid),
    onThermalStateChange: () => Effect.void,
    onSpeedLimitChange: () => Effect.void,
  });

  return {
    service,
    emit: (eventName: SimplePowerEventName) => {
      for (const listener of Array.from(listeners.get(eventName) ?? [])) {
        listener();
      }
    },
    listenerCount: (eventName: SimplePowerEventName) => listeners.get(eventName)?.size ?? 0,
  };
}

function makeFakeSafeStorage(initialAvailable = true) {
  let available = initialAvailable;
  let failDecrypt = false;
  let encryptCalls = 0;
  let decryptCalls = 0;
  const xorMask = 0x5a;
  const prefix = Buffer.from("safe-storage-v1:", "utf8");

  const service = ElectronSafeStorage.ElectronSafeStorage.of({
    isEncryptionAvailable: Effect.sync(() => available),
    encryptString: (value) =>
      Effect.sync(() => {
        encryptCalls += 1;
        const plainBytes = Buffer.from(value, "utf8");
        const masked = Buffer.alloc(plainBytes.byteLength);
        for (let i = 0; i < plainBytes.byteLength; i += 1) {
          masked[i] = plainBytes[i]! ^ xorMask;
        }
        return Uint8Array.from(Buffer.concat([prefix, masked]));
      }),
    decryptString: (value) =>
      Effect.suspend(() => {
        decryptCalls += 1;
        if (failDecrypt) {
          return Effect.fail(
            new ElectronSafeStorage.ElectronSafeStorageDecryptError({
              cause: new Error(`corrupted blob: ${Buffer.from(value).toString("base64")}`),
            }),
          );
        }
        const buf = Buffer.from(value);
        if (
          buf.byteLength < prefix.byteLength ||
          !buf.subarray(0, prefix.byteLength).equals(prefix)
        ) {
          return Effect.fail(
            new ElectronSafeStorage.ElectronSafeStorageDecryptError({
              cause: new Error("invalid prefix"),
            }),
          );
        }
        const body = buf.subarray(prefix.byteLength);
        const unmasked = Buffer.alloc(body.byteLength);
        for (let i = 0; i < body.byteLength; i += 1) {
          unmasked[i] = body[i]! ^ xorMask;
        }
        return Effect.succeed(unmasked.toString("utf8"));
      }),
    selectedStorageBackend: Effect.succeedSome("keychain"),
  });

  return {
    service,
    setAvailable: (next: boolean) => {
      available = next;
    },
    setFailDecrypt: (next: boolean) => {
      failDecrypt = next;
    },
    getEncryptCalls: () => encryptCalls,
    getDecryptCalls: () => decryptCalls,
  };
}

describe("DesktopCuaBridgeServer", () => {
  it.effect(
    "enforces Bearer auth (401), rejects Origin header (403), and enforces body limit (413)",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeDesktopCuaHost();
        const bridge = yield* Effect.acquireRelease(
          Effect.promise(() =>
            DesktopCuaBridgeServer.startDesktopCuaBridgeServer({
              host: fake.host,
              maxBodyBytes: 256,
            }),
          ),
          (handle) => Effect.promise(() => handle.dispose()),
        );

        expect(bridge.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
        expect(bridge.token).toMatch(/^[0-9a-f]{64}$/u);

        // Missing Authorization -> 401
        const missingAuth = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            body: JSON.stringify({ method: "preflight", params: {} }),
          }),
        );
        expect(missingAuth.statusCode).toBe(401);

        // Wrong token (same length) -> 401
        const wrongSameLength = "0".repeat(bridge.token.length);
        const badTokenSameLen = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${wrongSameLength}` },
            body: JSON.stringify({ method: "preflight", params: {} }),
          }),
        );
        expect(badTokenSameLen.statusCode).toBe(401);

        // Wrong token (different length) -> 401
        const badTokenDiffLen = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: "Bearer short" },
            body: JSON.stringify({ method: "preflight", params: {} }),
          }),
        );
        expect(badTokenDiffLen.statusCode).toBe(401);

        // Non-Bearer auth scheme -> 401
        const basicAuth = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Basic ${bridge.token}` },
            body: JSON.stringify({ method: "preflight", params: {} }),
          }),
        );
        expect(basicAuth.statusCode).toBe(401);

        // Browser Origin header rejected with 403 even with valid Bearer token
        const withOrigin = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: {
              Authorization: `Bearer ${bridge.token}`,
              Origin: "https://evil.example.com",
            },
            body: JSON.stringify({ method: "preflight", params: {} }),
          }),
        );
        expect(withOrigin.statusCode).toBe(403);

        // Unknown path -> 404, non-POST -> 405
        const notFound = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            path: "/other",
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: "{}",
          }),
        );
        expect(notFound.statusCode).toBe(404);

        const methodNotAllowed = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            method: "GET",
            headers: { Authorization: `Bearer ${bridge.token}` },
          }),
        );
        expect(methodNotAllowed.statusCode).toBe(405);

        // Oversized body -> 413
        const oversized = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({ method: "preflight", params: { pad: "x".repeat(512) } }),
          }),
        );
        expect(oversized.statusCode).toBe(413);

        // Unknown RPC method -> 400
        const unknownMethod = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({ method: "nonExistent", params: {} }),
          }),
        );
        expect(unknownMethod.statusCode).toBe(400);

        // None of the rejected requests reached the host
        expect(fake.calls).toHaveLength(0);
      }).pipe(Effect.scoped),
  );

  it.effect("routes loopback RPC calls to DesktopCuaHost and disposes cleanly on scope close", () =>
    Effect.gen(function* () {
      const fake = makeFakeDesktopCuaHost();
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        DesktopCuaBridgeServer.layerWith({ host: fake.host }),
        scope,
      );
      const bridge = Context.get(context, DesktopCuaBridgeServer.DesktopCuaBridge);

      const callRpc = (method: string, params: Record<string, unknown> = {}) =>
        Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({ method, params }),
          }),
        );

      const preflight = yield* callRpc("preflight");
      expect(preflight.statusCode).toBe(200);
      expect(preflight.json).toMatchObject({
        ok: true,
        result: {
          status: "ready",
          available: true,
          responsibleIdentity: { bundleId: "com.kmcode.desktop", pid: 4242 },
        },
      });

      const listWindows = yield* callRpc("listWindows", { pid: 101 });
      expect(listWindows.statusCode).toBe(200);
      expect(listWindows.json).toMatchObject({
        ok: true,
        result: {
          status: "delivered",
          data: [{ windowId: "77", pid: 101, appName: "Calculator" }],
        },
      });

      const observe = yield* callRpc("observeWindow", { pid: 101, windowId: "77" });
      expect(observe.statusCode).toBe(200);
      const observedTargetRef = (
        observe.json as { readonly result: { readonly data: { readonly targetRef: CuaTargetRef } } }
      ).result.data.targetRef;

      const click = yield* callRpc("click", {
        targetRef: { ...observedTargetRef, opaqueRef: "btn-eq" },
        deliveryMode: "background",
      });
      expect(click.statusCode).toBe(200);
      expect(click.json).toMatchObject({
        ok: true,
        result: { status: "delivered", data: { effect: "confirmed" } },
      });

      const typeText = yield* callRpc("typeText", {
        targetRef: observedTargetRef,
        text: "42",
        isSecret: true,
      });
      expect(typeText.statusCode).toBe(200);

      const pressKey = yield* callRpc("pressKey", {
        targetRef: observedTargetRef,
        key: "Return",
        modifiers: ["Meta"],
      });
      expect(pressKey.statusCode).toBe(200);

      const invokeMenu = yield* callRpc("invokeMenu", {
        targetRef: observedTargetRef,
        path: ["View", "Scientific"],
      });
      expect(invokeMenu.statusCode).toBe(200);

      const lock = yield* callRpc("setSensitiveLock", { reason: "secret_fill" });
      expect(lock.statusCode).toBe(200);
      expect(lock.json).toMatchObject({ ok: true, result: { locked: true } });

      const unlock = yield* callRpc("clearSensitiveLock", { reason: "secret_fill" });
      expect(unlock.statusCode).toBe(200);
      expect(unlock.json).toMatchObject({ ok: true, result: { locked: false } });

      const takeover = yield* callRpc("interruptForHumanTakeover", {
        reason: "user_clicked",
        sensitive: true,
      });
      expect(takeover.statusCode).toBe(200);
      expect(takeover.json).toMatchObject({
        ok: true,
        result: { controlGeneration: 2, paused: true, cancelledRequests: 1 },
      });

      const resumed = yield* callRpc("resumeAfterHumanTakeover");
      expect(resumed.statusCode).toBe(200);
      expect(resumed.json).toMatchObject({
        ok: true,
        result: { controlGeneration: 3, paused: false },
      });

      const disclosure = yield* callRpc("getDisclosureState");
      expect(disclosure.statusCode).toBe(200);
      expect(disclosure.json).toMatchObject({
        ok: true,
        result: {
          phase: "reading_controls",
          active: true,
          target: { pid: 101, windowId: "77", appName: "Calculator" },
        },
      });

      const endedLease = yield* callRpc("endDesktopLease", { reason: "turn_done" });
      expect(endedLease.statusCode).toBe(200);
      expect(endedLease.json).toMatchObject({
        ok: true,
        result: {
          phase: "stopped",
          active: false,
          lastReason: "turn_done",
        },
      });

      // Closing the Effect scope disposes both the HTTP listener and DesktopCuaHost
      expect(fake.getDisposeCount()).toBe(0);
      yield* Scope.close(scope, Exit.void);
      expect(fake.getDisposeCount()).toBe(1);
      expect(bridge.host.disposed).toBe(true);

      const afterClose = yield* Effect.promise(() =>
        sendHttpRequest({
          url: bridge.url,
          headers: { Authorization: `Bearer ${bridge.token}` },
          body: JSON.stringify({ method: "preflight", params: {} }),
        }).then(
          () => ({ ok: true as const }),
          () => ({ ok: false as const }),
        ),
      );
      expect(afterClose.ok).toBe(false);
    }),
  );

  it.effect("refuses binding to non-loopback addresses", () =>
    Effect.gen(function* () {
      const fake = makeFakeDesktopCuaHost();
      const attempt = yield* Effect.promise(() =>
        DesktopCuaBridgeServer.startDesktopCuaBridgeServer({
          host: fake.host,
          hostAddress: "0.0.0.0",
        }).then(
          () => ({ ok: true as const }),
          () => ({ ok: false as const }),
        ),
      );
      expect(attempt.ok).toBe(false);
    }),
  );

  it.effect(
    "hard-pauses automation and locks sensitive egress on lock-screen without auto-resuming on unlock-screen",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeDesktopCuaHost();
        const powerMonitor = makeFakePowerMonitor();
        const scope = yield* Scope.make();
        const layer = DesktopCuaBridgeServer.layerWith({ host: fake.host }).pipe(
          Layer.provide(
            Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, powerMonitor.service),
          ),
        );
        const context = yield* Layer.buildWithScope(layer, scope);
        const bridge = Context.get(context, DesktopCuaBridgeServer.DesktopCuaBridge);

        expect(powerMonitor.listenerCount("lock-screen")).toBe(1);
        expect(powerMonitor.listenerCount("suspend")).toBe(1);
        expect(powerMonitor.listenerCount("unlock-screen")).toBe(0);
        expect(bridge.host.pausedForHumanTakeover).toBe(false);
        expect(bridge.host.getControlGeneration()).toBe(1);

        // Lock-screen immediately triggers interruptForHumanTakeover({ sensitive: true })
        powerMonitor.emit("lock-screen");
        expect(bridge.host.pausedForHumanTakeover).toBe(true);
        expect(bridge.host.getControlGeneration()).toBe(2);
        expect(fake.calls).toContainEqual({
          method: "interruptForHumanTakeover",
          args: { reason: "lock-screen", sensitive: true },
        });

        const healthAfterLock = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({ method: "health", params: {} }),
          }),
        );
        expect(healthAfterLock.statusCode).toBe(200);
        expect(healthAfterLock.json).toMatchObject({
          ok: true,
          result: {
            controlGeneration: 2,
            egressState: {
              recordingSuppressed: true,
              sensitiveReasons: ["human_takeover"],
            },
          },
        });

        // Unlocking the OS screen MUST NOT auto-resume automation or clear sensitive lock
        powerMonitor.emit("unlock-screen");
        expect(bridge.host.pausedForHumanTakeover).toBe(true);
        expect(bridge.host.getControlGeneration()).toBe(2);
        expect(fake.calls.some((call) => call.method === "resumeAfterHumanTakeover")).toBe(false);

        // Suspend also hard-pauses and bumps controlGeneration
        powerMonitor.emit("suspend");
        expect(bridge.host.pausedForHumanTakeover).toBe(true);
        expect(bridge.host.getControlGeneration()).toBe(3);

        // Only explicit human resume clears the pause and sensitive lock
        const resumed = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({ method: "resumeAfterHumanTakeover", params: {} }),
          }),
        );
        expect(resumed.statusCode).toBe(200);
        expect(resumed.json).toMatchObject({
          ok: true,
          result: { controlGeneration: 4, paused: false },
        });
        expect(bridge.host.pausedForHumanTakeover).toBe(false);

        // Closing the Scope automatically removes powerMonitor listeners
        yield* Scope.close(scope, Exit.void);
        expect(powerMonitor.listenerCount("lock-screen")).toBe(0);
        expect(powerMonitor.listenerCount("suspend")).toBe(0);

        const callsBeforePostCloseEmit = fake.calls.length;
        powerMonitor.emit("lock-screen");
        expect(fake.calls).toHaveLength(callsBeforePostCloseEmit);
      }),
  );

  it.effect(
    "round-trips vaultEncrypt and vaultDecrypt over authenticated loopback HTTP and refuses when safeStorage is unavailable",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeDesktopCuaHost();
        const safeStorage = makeFakeSafeStorage(true);
        const scope = yield* Scope.make();
        const layer = DesktopCuaBridgeServer.layerWith({ host: fake.host }).pipe(
          Layer.provide(
            Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, safeStorage.service),
          ),
        );
        const context = yield* Layer.buildWithScope(layer, scope);
        const bridge = Context.get(context, DesktopCuaBridgeServer.DesktopCuaBridge);

        const dekBase64 = Buffer.from("0123456789abcdef0123456789abcdef", "utf8").toString(
          "base64",
        );

        // Unauthenticated vaultEncrypt -> 401
        const unauth = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            body: JSON.stringify({
              method: "vaultEncrypt",
              params: { plaintextBase64: dekBase64 },
            }),
          }),
        );
        expect(unauth.statusCode).toBe(401);
        expect(safeStorage.getEncryptCalls()).toBe(0);

        // Browser Origin header -> 403
        const withOrigin = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: {
              Authorization: `Bearer ${bridge.token}`,
              Origin: "https://evil.example.com",
            },
            body: JSON.stringify({
              method: "vaultEncrypt",
              params: { plaintextBase64: dekBase64 },
            }),
          }),
        );
        expect(withOrigin.statusCode).toBe(403);
        expect(safeStorage.getEncryptCalls()).toBe(0);

        // Authenticated vaultEncrypt -> ciphertextBase64
        const encrypted = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "vaultEncrypt",
              params: { plaintextBase64: dekBase64 },
            }),
          }),
        );
        expect(encrypted.statusCode).toBe(200);
        const ciphertextBase64 = (
          encrypted.json as {
            readonly ok: boolean;
            readonly result: { readonly ciphertextBase64: string };
          }
        ).result.ciphertextBase64;
        expect(typeof ciphertextBase64).toBe("string");
        expect(ciphertextBase64.length).toBeGreaterThan(0);
        expect(ciphertextBase64).not.toBe(dekBase64);
        expect(Buffer.from(ciphertextBase64, "base64").toString("utf8")).not.toContain(dekBase64);
        expect(safeStorage.getEncryptCalls()).toBe(1);

        // Authenticated vaultDecrypt -> original plaintextBase64
        const decrypted = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "vaultDecrypt",
              params: { ciphertextBase64 },
            }),
          }),
        );
        expect(decrypted.statusCode).toBe(200);
        expect(decrypted.json).toEqual({
          ok: true,
          result: { plaintextBase64: dekBase64 },
        });
        expect(safeStorage.getDecryptCalls()).toBe(1);

        // Invalid params -> 400
        const missingPlaintext = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({ method: "vaultEncrypt", params: {} }),
          }),
        );
        expect(missingPlaintext.statusCode).toBe(400);

        const emptyCiphertext = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "vaultDecrypt",
              params: { ciphertextBase64: "!!!" },
            }),
          }),
        );
        expect(emptyCiphertext.statusCode).toBe(400);

        // Decrypt failure returns sanitized error without leaking ciphertext
        safeStorage.setFailDecrypt(true);
        const decryptFailed = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "vaultDecrypt",
              params: { ciphertextBase64 },
            }),
          }),
        );
        expect(decryptFailed.statusCode).toBe(500);
        expect(decryptFailed.body).not.toContain(ciphertextBase64);
        expect(decryptFailed.body).not.toContain(dekBase64);
        safeStorage.setFailDecrypt(false);

        // When safeStorage.isEncryptionAvailable is false -> clean 503 refusal
        safeStorage.setAvailable(false);
        const unavailableEncrypt = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "vaultEncrypt",
              params: { plaintextBase64: dekBase64 },
            }),
          }),
        );
        expect(unavailableEncrypt.statusCode).toBe(503);
        expect(unavailableEncrypt.json).toMatchObject({ ok: false });

        const unavailableDecrypt = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "vaultDecrypt",
              params: { ciphertextBase64 },
            }),
          }),
        );
        expect(unavailableDecrypt.statusCode).toBe(503);
        expect(unavailableDecrypt.json).toMatchObject({ ok: false });

        yield* Scope.close(scope, Exit.void);

        // Bridge started without ElectronSafeStorage also refuses vault RPCs cleanly (503)
        const noSafeStorageBridge = yield* Effect.acquireRelease(
          Effect.promise(() =>
            DesktopCuaBridgeServer.startDesktopCuaBridgeServer({
              host: makeFakeDesktopCuaHost().host,
            }),
          ),
          (handle) => Effect.promise(() => handle.dispose()),
        );
        const missingSafeStorage = yield* Effect.promise(() =>
          sendHttpRequest({
            url: noSafeStorageBridge.url,
            headers: { Authorization: `Bearer ${noSafeStorageBridge.token}` },
            body: JSON.stringify({
              method: "vaultEncrypt",
              params: { plaintextBase64: dekBase64 },
            }),
          }),
        );
        expect(missingSafeStorage.statusCode).toBe(503);
        expect(missingSafeStorage.json).toMatchObject({ ok: false });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "attaches the disclosure controller inside DesktopCuaBridge.make and disposes it cleanly on scope close",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeDesktopCuaHost();
        let hudUpdates = 0;
        let hudDestroyed = 0;
        let trayDestroyed = 0;
        const mockDisclosurePlatform: DesktopCuaDisclosurePlatform = {
          createHud: () => ({
            update: () => {
              hudUpdates += 1;
            },
            hide: () => undefined,
            destroy: () => {
              hudDestroyed += 1;
            },
          }),
          createOverlay: () => ({
            update: () => undefined,
            hide: () => undefined,
            destroy: () => undefined,
          }),
          createTray: () => ({
            update: () => undefined,
            destroy: () => {
              trayDestroyed += 1;
            },
          }),
        };

        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          DesktopCuaBridgeServer.layerWith({
            host: fake.host,
            disclosurePlatform: mockDisclosurePlatform,
          }),
          scope,
        );
        const bridge = Context.get(context, DesktopCuaBridgeServer.DesktopCuaBridge);

        const obsRes = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "observeWindow",
              params: { pid: 101, windowId: "77", includeScreenshot: true },
            }),
          }),
        );
        expect(obsRes.statusCode).toBe(200);
        expect(hudUpdates).toBe(1);
        expect(trayDestroyed).toBe(0);

        yield* Scope.close(scope, Exit.void);
        expect(hudDestroyed).toBe(1);
        expect(trayDestroyed).toBe(1);
      }),
  );

  it.effect(
    "ignores OS lock-screen and suspend events when no desktop worker or CUA lease is active",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeDesktopCuaHost();
        const idleHost: DesktopCuaHost = {
          ...fake.host,
          get workerAlive() {
            return false;
          },
          get disposed() {
            return fake.host.disposed;
          },
          get pausedForHumanTakeover() {
            return fake.host.pausedForHumanTakeover;
          },
        };
        const powerMonitor = makeFakePowerMonitor();
        const scope = yield* Scope.make();
        const layer = DesktopCuaBridgeServer.layerWith({ host: idleHost }).pipe(
          Layer.provide(
            Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, powerMonitor.service),
          ),
        );
        const context = yield* Layer.buildWithScope(layer, scope);
        const bridge = Context.get(context, DesktopCuaBridgeServer.DesktopCuaBridge);

        powerMonitor.emit("lock-screen");
        powerMonitor.emit("suspend");
        expect(bridge.host.pausedForHumanTakeover).toBe(false);
        expect(bridge.host.getControlGeneration()).toBe(1);
        expect(fake.calls.some((call) => call.method === "interruptForHumanTakeover")).toBe(false);

        yield* Scope.close(scope, Exit.void);
      }),
  );

  it.effect(
    "opens live preview stream only on visual seeing (not AX-only reading), broadcasts frames, and revokes lease on -3817 user stop",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeDesktopCuaHost();
        const events: DesktopCuaLivePreviewEvent[] = [];
        let starts = 0;
        let stops = 0;
        let activeCallbacks: DesktopLivePreviewStreamCallbacks | undefined;
        let lastBinding: DesktopLivePreviewSessionBinding | undefined;

        const fakeTransport: DesktopLivePreviewTransport = {
          start: async (binding, callbacks) => {
            starts += 1;
            lastBinding = binding;
            activeCallbacks = callbacks;
            return {
              stop: () => {
                stops += 1;
              },
            };
          },
        };

        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          DesktopCuaBridgeServer.layerWith({
            host: fake.host,
            disableDisclosure: true,
            livePreviewTransport: fakeTransport,
            onLivePreviewEvent: (event) => events.push(event),
          }),
          scope,
        );
        const bridge = Context.get(context, DesktopCuaBridgeServer.DesktopCuaBridge);

        // AX-only read (includeScreenshot: false) must NOT open a video stream.
        const axRes = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "observeWindow",
              params: { pid: 101, windowId: "77", includeScreenshot: false },
            }),
          }),
        );
        expect(axRes.statusCode).toBe(200);
        yield* Effect.promise(() => Promise.resolve());
        expect(starts).toBe(0);

        // Visual observation (includeScreenshot: true) opens the window-filtered live stream.
        const visualRes = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "observeWindow",
              params: { pid: 101, windowId: "77", includeScreenshot: true, threadId: "thread-a" },
            }),
          }),
        );
        expect(visualRes.statusCode).toBe(200);
        yield* Effect.promise(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(starts).toBe(1);
        expect(lastBinding).toMatchObject({ pid: 101, windowId: "77" });

        activeCallbacks?.onFrame({
          mimeType: "image/jpeg",
          dataBase64: "AQID",
          width: 400,
          height: 300,
          timestampMs: 1000,
          sequence: 1,
        });
        expect(events.at(-1)).toMatchObject({
          type: "frame",
          dataBase64: "AQID",
          threadId: "thread-a",
        });

        // Another thread reading another window does not take this stream's thread or name away.
        yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "observeWindow",
              params: { pid: 303, windowId: "99", includeScreenshot: false, threadId: "thread-b" },
            }),
          }),
        );
        activeCallbacks?.onFrame({
          mimeType: "image/jpeg",
          dataBase64: "BAUG",
          width: 400,
          height: 300,
          timestampMs: 1250,
          sequence: 2,
        });
        expect(events.at(-1)).toMatchObject({
          type: "frame",
          dataBase64: "BAUG",
          windowId: "77",
          appName: "Calculator",
          threadId: "thread-a",
        });

        // User dismissing preview stops stream without revoking lease and prevents immediate reopen.
        const closeRes = yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "closeLivePreview",
              params: { reason: "user_closed_preview" },
            }),
          }),
        );
        expect(closeRes.statusCode).toBe(200);
        expect(stops).toBe(1);
        expect(bridge.host.pausedForHumanTakeover).toBe(false);

        // Re-observing the same window within the same generation stays closed.
        yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "observeWindow",
              params: { pid: 101, windowId: "77", includeScreenshot: true },
            }),
          }),
        );
        yield* Effect.promise(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(starts).toBe(1);

        // Switching to a new window opens a fresh stream; OS -3817 Stop revokes the entire lease.
        yield* Effect.promise(() =>
          sendHttpRequest({
            url: bridge.url,
            headers: { Authorization: `Bearer ${bridge.token}` },
            body: JSON.stringify({
              method: "observeWindow",
              params: { pid: 202, windowId: "88", includeScreenshot: true },
            }),
          }),
        );
        yield* Effect.promise(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(starts).toBe(2);

        activeCallbacks?.onError({
          kind: "user_stopped",
          code: SC_STREAM_ERROR_USER_STOPPED,
          message: "User stopped ScreenCaptureKit stream",
        });
        expect(bridge.host.pausedForHumanTakeover).toBe(true);
        expect(events.some((e) => e.type === "clear" && e.status === "revoked")).toBe(true);

        yield* Scope.close(scope, Exit.void);
      }),
  );
});
