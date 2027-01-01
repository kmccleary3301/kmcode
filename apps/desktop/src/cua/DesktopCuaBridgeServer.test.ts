// oxlint-disable effecttsgo/node-builtin-import -- Loopback bridge integration tests send raw HTTP requests over node:http.

import * as NodeHttp from "node:http";

import { deliveredOutcome, type CuaTargetRef } from "@kmcode/cua-core/contract";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as DesktopCuaBridgeServer from "./DesktopCuaBridgeServer.ts";
import type { DesktopCuaHost } from "./DesktopCuaHost.ts";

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
});
