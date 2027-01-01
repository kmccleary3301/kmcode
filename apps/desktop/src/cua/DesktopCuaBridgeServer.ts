// oxlint-disable effecttsgo/node-builtin-import -- Loopback HTTP RPC bridge uses node:http and node:crypto directly in the Electron main process.

import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import type { CuaCoordinateUnit, CuaPoint, CuaTargetRef } from "@kmcode/cua-core/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import {
  createDesktopCuaHost,
  type DesktopCuaCallOptions,
  type DesktopCuaHost,
  type DesktopCuaHostClickInput,
  type DesktopCuaHostOptions,
} from "./DesktopCuaHost.ts";

export const DESKTOP_CUA_BRIDGE_URL_ENV = "T3_DESKTOP_CUA_BRIDGE_URL";
export const DESKTOP_CUA_BRIDGE_TOKEN_ENV = "T3_DESKTOP_CUA_BRIDGE_TOKEN";
export const DESKTOP_CUA_BRIDGE_RPC_PATH = "/rpc";
export const DESKTOP_CUA_BRIDGE_MAX_BODY_BYTES = 16 * 1024 * 1024;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const TOKEN_BYTES = 32;

export type DesktopCuaBridgeMethod =
  | "preflight"
  | "health"
  | "listApps"
  | "listWindows"
  | "observeWindow"
  | "click"
  | "typeText"
  | "pressKey"
  | "invokeMenu"
  | "setSensitiveLock"
  | "clearSensitiveLock"
  | "interruptForHumanTakeover"
  | "resumeAfterHumanTakeover";

export interface DesktopCuaBridgeServerOptions {
  readonly host?: DesktopCuaHost | undefined;
  readonly hostOptions?: DesktopCuaHostOptions | undefined;
  readonly token?: string | undefined;
  readonly maxBodyBytes?: number | undefined;
  readonly hostAddress?: string | undefined;
  readonly port?: number | undefined;
}

export interface DesktopCuaBridgeHandle {
  readonly url: string;
  readonly token: string;
  readonly host: DesktopCuaHost;
  readonly port: number;
  readonly dispose: () => Promise<void>;
}

export interface DesktopCuaBridgeServiceShape {
  readonly url: string;
  readonly token: string;
  readonly host: DesktopCuaHost;
}

class RpcBadRequestError extends Schema.TaggedError<RpcBadRequestError>()("RpcBadRequestError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

class PayloadTooLargeError extends Schema.TaggedError<PayloadTooLargeError>()(
  "PayloadTooLargeError",
  {
    maxBytes: Schema.Number,
  },
) {
  override get message(): string {
    return `Request body exceeded maximum size of ${this.maxBytes} bytes`;
  }
}

const isRpcBadRequestError = Schema.is(RpcBadRequestError);
const isPayloadTooLargeError = Schema.is(PayloadTooLargeError);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const provided = Buffer.from(authHeader.slice("Bearer ".length), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.byteLength !== expected.byteLength) {
    NodeCrypto.timingSafeEqual(expected, expected);
    return false;
  }
  return NodeCrypto.timingSafeEqual(provided, expected);
}

function writeJsonResponse(
  res: NodeHttp.ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  if (res.writableEnded || res.destroyed) return;
  const serialized = JSON.stringify(payload, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
  const body = Buffer.from(serialized, "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.byteLength),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

async function readRequestBody(req: NodeHttp.IncomingMessage, maxBytes: number): Promise<string> {
  const rawLength = req.headers["content-length"];
  if (typeof rawLength === "string") {
    const declared = Number(rawLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new PayloadTooLargeError({ maxBytes });
    }
  }

  const chunks: Array<Buffer> = [];
  let totalBytes = 0;

  for await (const rawChunk of req) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(String(rawChunk), "utf8");
    totalBytes += chunk.byteLength;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError({ maxBytes });
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

function requireTargetRef(params: Record<string, unknown>, method: string): CuaTargetRef {
  if (!isObjectRecord(params.targetRef)) {
    throw new RpcBadRequestError({
      detail: `Method "${method}" requires object param "targetRef"`,
    });
  }
  return params.targetRef as unknown as CuaTargetRef;
}

function readOptionalDeliveryMode(
  value: unknown,
  method: string,
): "background" | "foreground" | undefined {
  if (value === undefined) return undefined;
  if (value === "background" || value === "foreground") return value;
  throw new RpcBadRequestError({
    detail: `Method "${method}" received invalid deliveryMode "${String(value)}"`,
  });
}

function parseClickInput(params: Record<string, unknown>): DesktopCuaHostClickInput {
  const targetRef = requireTargetRef(params, "click");
  const deliveryMode = readOptionalDeliveryMode(params.deliveryMode, "click");

  if (params.point !== undefined) {
    if (
      !isObjectRecord(params.point) ||
      typeof params.point.x !== "number" ||
      typeof params.point.y !== "number"
    ) {
      throw new RpcBadRequestError({
        detail: 'Method "click" requires numeric point { x, y }',
      });
    }
    const point: CuaPoint = { x: params.point.x, y: params.point.y };
    const unit = typeof params.unit === "string" ? (params.unit as CuaCoordinateUnit) : undefined;
    return {
      targetRef,
      point,
      ...(unit !== undefined ? { unit } : {}),
      ...(deliveryMode !== undefined ? { deliveryMode } : {}),
    };
  }

  const verifyLiveState =
    typeof params.verifyLiveState === "boolean" ? params.verifyLiveState : undefined;
  return {
    targetRef,
    ...(deliveryMode !== undefined ? { deliveryMode } : {}),
    ...(verifyLiveState !== undefined ? { verifyLiveState } : {}),
  };
}

async function dispatchRpcMethod(
  host: DesktopCuaHost,
  method: string,
  params: Record<string, unknown>,
  callOptions: DesktopCuaCallOptions,
): Promise<unknown> {
  switch (method as DesktopCuaBridgeMethod) {
    case "preflight":
      return host.preflight(callOptions);

    case "health":
      return host.health(callOptions);

    case "listApps":
      return host.listApps(callOptions);

    case "listWindows": {
      const pid = params.pid;
      if (pid !== undefined && (typeof pid !== "number" || !Number.isFinite(pid))) {
        throw new RpcBadRequestError({
          detail: 'Method "listWindows" param "pid" must be a finite number',
        });
      }
      return host.listWindows({
        ...callOptions,
        ...(pid !== undefined ? { pid } : {}),
      });
    }

    case "observeWindow": {
      const pid = params.pid;
      const windowId = params.windowId;
      if (typeof pid !== "number" || !Number.isFinite(pid)) {
        throw new RpcBadRequestError({
          detail: 'Method "observeWindow" requires finite numeric param "pid"',
        });
      }
      if (typeof windowId !== "string" && typeof windowId !== "number") {
        throw new RpcBadRequestError({
          detail: 'Method "observeWindow" requires string or number param "windowId"',
        });
      }
      return host.observeWindow(pid, windowId, {
        ...callOptions,
        ...(typeof params.includeAccessibilityTree === "boolean"
          ? { includeAccessibilityTree: params.includeAccessibilityTree }
          : {}),
        ...(typeof params.includeScreenshot === "boolean"
          ? { includeScreenshot: params.includeScreenshot }
          : {}),
      });
    }

    case "click":
      return host.click(parseClickInput(params), callOptions);

    case "typeText": {
      const targetRef = requireTargetRef(params, "typeText");
      if (typeof params.text !== "string") {
        throw new RpcBadRequestError({
          detail: 'Method "typeText" requires string param "text"',
        });
      }
      return host.typeText(targetRef, params.text, {
        ...callOptions,
        ...(typeof params.isSecret === "boolean" ? { isSecret: params.isSecret } : {}),
      });
    }

    case "pressKey": {
      const targetRef = requireTargetRef(params, "pressKey");
      if (typeof params.key !== "string") {
        throw new RpcBadRequestError({
          detail: 'Method "pressKey" requires string param "key"',
        });
      }
      if (
        params.modifiers !== undefined &&
        (!Array.isArray(params.modifiers) ||
          params.modifiers.some((item) => typeof item !== "string"))
      ) {
        throw new RpcBadRequestError({
          detail: 'Method "pressKey" param "modifiers" must be a string array',
        });
      }
      return host.pressKey(targetRef, params.key, {
        ...callOptions,
        ...(params.modifiers !== undefined
          ? { modifiers: params.modifiers as ReadonlyArray<string> }
          : {}),
      });
    }

    case "invokeMenu": {
      const targetRef = requireTargetRef(params, "invokeMenu");
      if (
        !Array.isArray(params.path) ||
        params.path.length === 0 ||
        params.path.some((segment) => typeof segment !== "string")
      ) {
        throw new RpcBadRequestError({
          detail: 'Method "invokeMenu" requires non-empty string array "path"',
        });
      }
      const deliveryMode = readOptionalDeliveryMode(params.deliveryMode, "invokeMenu");
      return host.invokeMenu(targetRef, params.path as ReadonlyArray<string>, {
        ...callOptions,
        ...(deliveryMode !== undefined ? { deliveryMode } : {}),
      });
    }

    case "setSensitiveLock":
      return host.setSensitiveLock(typeof params.reason === "string" ? params.reason : undefined);

    case "clearSensitiveLock":
      return host.clearSensitiveLock(typeof params.reason === "string" ? params.reason : undefined);

    case "interruptForHumanTakeover":
      return host.interruptForHumanTakeover({
        ...(typeof params.reason === "string" ? { reason: params.reason } : {}),
        ...(typeof params.sensitive === "boolean" ? { sensitive: params.sensitive } : {}),
      });

    case "resumeAfterHumanTakeover":
      return host.resumeAfterHumanTakeover();

    default:
      throw new RpcBadRequestError({
        detail: `Unknown Desktop CUA RPC method "${method}"`,
      });
  }
}

export async function startDesktopCuaBridgeServer(
  options?: DesktopCuaBridgeServerOptions,
): Promise<DesktopCuaBridgeHandle> {
  const hostAddress = options?.hostAddress ?? "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(hostAddress)) {
    throw new Error(`Desktop CUA bridge must bind to loopback only; refused host "${hostAddress}"`);
  }
  const listenPort = options?.port ?? 0;
  const maxBodyBytes = options?.maxBodyBytes ?? DESKTOP_CUA_BRIDGE_MAX_BODY_BYTES;
  const token = options?.token ?? NodeCrypto.randomBytes(TOKEN_BYTES).toString("hex");
  const host = options?.host ?? createDesktopCuaHost(options?.hostOptions);
  const activeControllers = new Set<AbortController>();
  let disposePromise: Promise<void> | undefined;

  const handleRequest = async (
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ): Promise<void> => {
    if (req.headers.origin !== undefined) {
      writeJsonResponse(res, 403, {
        ok: false,
        error: "Origin header is forbidden on the loopback Desktop CUA bridge",
      });
      return;
    }

    if (!verifyBearerToken(req.headers.authorization, token)) {
      writeJsonResponse(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }

    const pathname = (req.url ?? "/").split("?")[0];
    if (pathname !== DESKTOP_CUA_BRIDGE_RPC_PATH) {
      writeJsonResponse(res, 404, { ok: false, error: "Not found" });
      return;
    }

    if (req.method !== "POST") {
      writeJsonResponse(res, 405, { ok: false, error: "Method not allowed" }, { Allow: "POST" });
      return;
    }

    let rawBody: string;
    try {
      rawBody = await readRequestBody(req, maxBodyBytes);
    } catch (error) {
      if (isPayloadTooLargeError(error)) {
        writeJsonResponse(res, 413, { ok: false, error: error.message });
        return;
      }
      writeJsonResponse(res, 400, {
        ok: false,
        error: error instanceof Error ? error.message : "Failed to read request body",
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      writeJsonResponse(res, 400, { ok: false, error: "Invalid JSON request body" });
      return;
    }

    if (!isObjectRecord(parsed) || typeof parsed.method !== "string") {
      writeJsonResponse(res, 400, {
        ok: false,
        error: 'RPC payload must be a JSON object containing string field "method"',
      });
      return;
    }

    const params = parsed.params === undefined ? {} : parsed.params;
    if (!isObjectRecord(params)) {
      writeJsonResponse(res, 400, {
        ok: false,
        error: 'RPC field "params" must be a JSON object when provided',
      });
      return;
    }

    const timeoutMs =
      typeof parsed.timeoutMs === "number" &&
      Number.isFinite(parsed.timeoutMs) &&
      parsed.timeoutMs > 0
        ? parsed.timeoutMs
        : undefined;

    const controller = new AbortController();
    activeControllers.add(controller);
    const onResponseClose = () => {
      if (!res.writableEnded) {
        controller.abort(new Error("Desktop CUA bridge client disconnected"));
      }
    };
    res.once("close", onResponseClose);

    try {
      const result = await dispatchRpcMethod(host, parsed.method, params, {
        signal: controller.signal,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      writeJsonResponse(res, 200, { ok: true, result });
    } catch (error) {
      if (isRpcBadRequestError(error)) {
        writeJsonResponse(res, 400, { ok: false, error: error.message });
        return;
      }
      writeJsonResponse(res, 500, {
        ok: false,
        error: error instanceof Error ? error.message : "Desktop CUA RPC failed",
      });
    } finally {
      res.off("close", onResponseClose);
      activeControllers.delete(controller);
    }
  };

  const server = NodeHttp.createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      writeJsonResponse(res, 500, {
        ok: false,
        error: error instanceof Error ? error.message : "Unhandled Desktop CUA bridge error",
      });
    });
  });

  const boundPort = await new Promise<number>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("Desktop CUA bridge server did not bind to a TCP port"));
        return;
      }
      resolve(address.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(listenPort, hostAddress);
  }).catch(async (error: unknown) => {
    await host.dispose().catch(() => undefined);
    throw error;
  });

  const formattedHost = hostAddress.includes(":") ? `[${hostAddress}]` : hostAddress;
  const url = `http://${formattedHost}:${boundPort}`;

  const dispose = (): Promise<void> => {
    if (disposePromise !== undefined) return disposePromise;
    disposePromise = (async () => {
      for (const controller of Array.from(activeControllers)) {
        controller.abort(new Error("Desktop CUA bridge server shutting down"));
      }
      activeControllers.clear();

      await new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        server.closeAllConnections?.();
      });

      await host.dispose();
    })();
    return disposePromise;
  };

  return {
    url,
    token,
    host,
    port: boundPort,
    dispose,
  };
}

export class DesktopCuaBridgeStartError extends Schema.TaggedError<DesktopCuaBridgeStartError>()(
  "DesktopCuaBridgeStartError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to start Desktop CUA loopback bridge server.";
  }
}

export class DesktopCuaBridge extends Context.Service<
  DesktopCuaBridge,
  DesktopCuaBridgeServiceShape
>()("@t3tools/desktop/cua/DesktopCuaBridgeServer/DesktopCuaBridge") {}

export const make = Effect.fn("DesktopCuaBridge.make")(function* (
  options?: DesktopCuaBridgeServerOptions,
): Effect.fn.Return<DesktopCuaBridgeServiceShape, DesktopCuaBridgeStartError, Scope.Scope> {
  const handle = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => startDesktopCuaBridgeServer(options),
      catch: (cause) => new DesktopCuaBridgeStartError({ cause }),
    }),
    (bridge) => Effect.promise(() => bridge.dispose()),
  );

  return DesktopCuaBridge.of({
    url: handle.url,
    token: handle.token,
    host: handle.host,
  });
});

export const layer = Layer.effect(DesktopCuaBridge, make());

export const layerWith = (options?: DesktopCuaBridgeServerOptions) =>
  Layer.effect(DesktopCuaBridge, make(options));
