// oxlint-disable effecttsgo/node-builtin-import -- Loopback HTTP RPC bridge uses node:http and node:crypto directly in the Electron main process.

import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import type { DesktopCuaLivePreviewEvent } from "@t3tools/contracts";
import type { CuaCoordinateUnit, CuaPoint, CuaTargetRef } from "@kmcode/cua-core/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import {
  createDesktopCuaDisclosureController,
  createElectronDisclosurePlatform,
  type DesktopCuaDisclosurePlatform,
} from "./DesktopCuaDisclosure.ts";
import {
  createDesktopCuaHost,
  type DesktopCuaCallOptions,
  type DesktopCuaDisclosureTarget,
  type DesktopCuaGlobalShortcutAdapter,
  type DesktopCuaHost,
  type DesktopCuaHostClickInput,
  type DesktopCuaHostOptions,
} from "./DesktopCuaHost.ts";
import { createMacosWindowWatch, createPollingWindowWatch } from "./DesktopCuaWindowWatch.ts";
import { CUA_MACOS_HELPER_ENV, createMacosWindowHolder } from "./MacosCoveredWindow.ts";
import {
  createDesktopLivePreviewStreamController,
  type DesktopLivePreviewStreamController,
  type DesktopLivePreviewTransport,
} from "./DesktopLivePreviewStream.ts";
import {
  createMacosScreenCaptureKitTransport,
  resolveMacosCuaLivePreviewBinaryPath,
} from "./MacosScreenCaptureKitTransport.ts";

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
  | "scroll"
  | "launchApp"
  | "invokeMenu"
  | "setSensitiveLock"
  | "clearSensitiveLock"
  | "interruptForHumanTakeover"
  | "resumeAfterHumanTakeover"
  | "endDesktopLease"
  | "getDisclosureState"
  | "getLivePreviewState"
  | "closeLivePreview"
  | "vaultEncrypt"
  | "vaultDecrypt";

/** Structural subset of `ElectronSafeStorage` for vault DEK wrap/unwrap over the loopback bridge. */
export type DesktopCuaBridgeSafeStorage = Pick<
  ElectronSafeStorage.ElectronSafeStorage["Service"],
  "isEncryptionAvailable" | "encryptString" | "decryptString"
>;

export interface DesktopCuaBridgeServerOptions {
  readonly host?: DesktopCuaHost | undefined;
  readonly hostOptions?: DesktopCuaHostOptions | undefined;
  readonly safeStorage?: DesktopCuaBridgeSafeStorage | undefined;
  readonly disclosurePlatform?: DesktopCuaDisclosurePlatform | undefined;
  readonly disableDisclosure?: boolean | undefined;
  readonly livePreviewTransport?: DesktopLivePreviewTransport | undefined;
  readonly disableLivePreview?: boolean | undefined;
  readonly onLivePreviewEvent?: ((event: DesktopCuaLivePreviewEvent) => void) | undefined;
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
  readonly livePreview?: DesktopLivePreviewStreamController | undefined;
  readonly closeLivePreview?: ((reason?: string) => Promise<void>) | undefined;
}

class RpcBadRequestError extends Schema.TaggedError<RpcBadRequestError>()("RpcBadRequestError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

class RpcServiceUnavailableError extends Schema.TaggedError<RpcServiceUnavailableError>()(
  "RpcServiceUnavailableError",
  {
    detail: Schema.String,
  },
) {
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
const isRpcServiceUnavailableError = Schema.is(RpcServiceUnavailableError);
const isPayloadTooLargeError = Schema.is(PayloadTooLargeError);

interface RpcDispatchContext {
  readonly safeStorage: DesktopCuaBridgeSafeStorage | undefined;
  readonly runEffect: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
  readonly getLivePreview?: (() => DesktopLivePreviewStreamController | undefined) | undefined;
  readonly closeLivePreview?: ((reason?: string) => Promise<void>) | undefined;
}

async function requireAvailableSafeStorage(
  rpcContext: RpcDispatchContext,
): Promise<DesktopCuaBridgeSafeStorage> {
  if (rpcContext.safeStorage === undefined) {
    throw new RpcServiceUnavailableError({
      detail: "Electron safeStorage is unavailable on this desktop host",
    });
  }
  let available: boolean;
  try {
    available = await rpcContext.runEffect(rpcContext.safeStorage.isEncryptionAvailable);
  } catch {
    throw new RpcServiceUnavailableError({
      detail: "Electron safeStorage availability check failed",
    });
  }
  if (!available) {
    throw new RpcServiceUnavailableError({
      detail: "Electron safeStorage encryption is not available",
    });
  }
  return rpcContext.safeStorage;
}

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
  rpcContext: RpcDispatchContext,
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
        ...(typeof params.threadId === "string" ? { threadId: params.threadId } : {}),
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

    case "scroll": {
      const targetRef = requireTargetRef(params, "scroll");
      const { deltaX, deltaY, point, unit } = params;
      if (
        [deltaX, deltaY].some((delta) => delta !== undefined && typeof delta !== "number") ||
        (point !== undefined &&
          (!isObjectRecord(point) || typeof point.x !== "number" || typeof point.y !== "number"))
      ) {
        throw new RpcBadRequestError({
          detail: 'Method "scroll" requires numeric "deltaX", "deltaY", and "point" { x, y }',
        });
      }
      return host.scroll(
        targetRef,
        {
          deltaX: deltaX as number | undefined,
          deltaY: deltaY as number | undefined,
          point: point as CuaPoint | undefined,
          unit: unit as CuaCoordinateUnit | undefined,
        },
        callOptions,
      );
    }

    case "launchApp": {
      const targetRef = requireTargetRef(params, "launchApp");
      const { name, bundleId, urls, args, newInstance } = params;
      if (
        [name, bundleId].some((value) => value !== undefined && typeof value !== "string") ||
        [urls, args].some(
          (value) =>
            value !== undefined &&
            (!Array.isArray(value) || value.some((item) => typeof item !== "string")),
        )
      ) {
        throw new RpcBadRequestError({
          detail:
            'Method "launchApp" requires string "name" or "bundleId" and string arrays "urls" and "args"',
        });
      }
      return host.launchApp(
        targetRef,
        {
          name: name as string | undefined,
          bundleId: bundleId as string | undefined,
          urls: urls as ReadonlyArray<string> | undefined,
          args: args as ReadonlyArray<string> | undefined,
          newInstance: newInstance === true,
        },
        {
          ...callOptions,
          deliveryMode: readOptionalDeliveryMode(params.deliveryMode, "launchApp"),
        },
      );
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
      return host.resumeAfterHumanTakeover(
        typeof params.reason === "string" || typeof params.messageSentAtMs === "number"
          ? {
              ...(typeof params.reason === "string" ? { reason: params.reason } : {}),
              ...(typeof params.messageSentAtMs === "number"
                ? { messageSentAtMs: params.messageSentAtMs }
                : {}),
            }
          : undefined,
      );

    case "endDesktopLease":
      return host.endLease(
        typeof params.reason === "string" ? params.reason : undefined,
        typeof params.threadId === "string" ? params.threadId : undefined,
      );

    case "getDisclosureState":
      return host.getDisclosureState();

    case "getLivePreviewState": {
      const controller = rpcContext.getLivePreview?.();
      return controller === undefined ? null : controller.getState();
    }

    case "closeLivePreview": {
      const reason = typeof params.reason === "string" ? params.reason : undefined;
      if (rpcContext.closeLivePreview !== undefined) {
        await rpcContext.closeLivePreview(reason);
      }
      const controller = rpcContext.getLivePreview?.();
      return controller === undefined ? null : controller.getState();
    }

    case "vaultEncrypt": {
      const plaintextBase64 = params.plaintextBase64;
      if (typeof plaintextBase64 !== "string" || plaintextBase64.length === 0) {
        throw new RpcBadRequestError({
          detail: 'Method "vaultEncrypt" requires non-empty string param "plaintextBase64"',
        });
      }
      const safeStorage = await requireAvailableSafeStorage(rpcContext);
      let encrypted: Uint8Array;
      try {
        encrypted = await rpcContext.runEffect(safeStorage.encryptString(plaintextBase64));
      } catch {
        throw new Error("Electron safeStorage failed to encrypt vault payload");
      }
      return {
        ciphertextBase64: Buffer.from(encrypted).toString("base64"),
      };
    }

    case "vaultDecrypt": {
      const ciphertextBase64 = params.ciphertextBase64;
      if (typeof ciphertextBase64 !== "string" || ciphertextBase64.trim().length === 0) {
        throw new RpcBadRequestError({
          detail: 'Method "vaultDecrypt" requires non-empty string param "ciphertextBase64"',
        });
      }
      const ciphertextBytes = Buffer.from(ciphertextBase64, "base64");
      if (ciphertextBytes.byteLength === 0) {
        throw new RpcBadRequestError({
          detail: 'Method "vaultDecrypt" param "ciphertextBase64" must be valid non-empty base64',
        });
      }
      const safeStorage = await requireAvailableSafeStorage(rpcContext);
      let decrypted: string;
      try {
        decrypted = await rpcContext.runEffect(safeStorage.decryptString(ciphertextBytes));
      } catch {
        throw new Error("Electron safeStorage failed to decrypt vault payload");
      }
      return {
        plaintextBase64: decrypted,
      };
    }

    default:
      throw new RpcBadRequestError({
        detail: `Unknown Desktop CUA RPC method "${method}"`,
      });
  }
}

async function startDesktopCuaBridgeServerInternal(
  options: DesktopCuaBridgeServerOptions | undefined,
  runEffect: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>,
  livePreviewHooks?: {
    readonly getLivePreview: () => DesktopLivePreviewStreamController | undefined;
    readonly closeLivePreview: (reason?: string) => Promise<void>;
  },
): Promise<DesktopCuaBridgeHandle> {
  const hostAddress = options?.hostAddress ?? "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(hostAddress)) {
    throw new Error(`Desktop CUA bridge must bind to loopback only; refused host "${hostAddress}"`);
  }
  const listenPort = options?.port ?? 0;
  const maxBodyBytes = options?.maxBodyBytes ?? DESKTOP_CUA_BRIDGE_MAX_BODY_BYTES;
  const token = options?.token ?? NodeCrypto.randomBytes(TOKEN_BYTES).toString("hex");
  const host = options?.host ?? createDesktopCuaHost(options?.hostOptions);
  const rpcContext: RpcDispatchContext = {
    safeStorage: options?.safeStorage,
    runEffect,
    ...(livePreviewHooks !== undefined
      ? {
          getLivePreview: livePreviewHooks.getLivePreview,
          closeLivePreview: livePreviewHooks.closeLivePreview,
        }
      : {}),
  };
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
      const result = await dispatchRpcMethod(
        host,
        parsed.method,
        params,
        {
          signal: controller.signal,
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        },
        rpcContext,
      );
      writeJsonResponse(res, 200, { ok: true, result });
    } catch (error) {
      if (isRpcBadRequestError(error)) {
        writeJsonResponse(res, 400, { ok: false, error: error.message });
        return;
      }
      if (isRpcServiceUnavailableError(error)) {
        writeJsonResponse(res, 503, { ok: false, error: error.message });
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

export function startDesktopCuaBridgeServer(
  options?: DesktopCuaBridgeServerOptions,
): Promise<DesktopCuaBridgeHandle> {
  return startDesktopCuaBridgeServerInternal(options, Effect.runPromise);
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

function resolveElectronDisplayScale(bounds: {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}): number | undefined {
  const runtime = Electron as unknown as {
    readonly screen?: {
      readonly screenToDipRect?: (
        window: null,
        rect: { x: number; y: number; width: number; height: number },
      ) => { x: number; y: number; width: number; height: number };
      readonly getDisplayMatching?: (rect: {
        x: number;
        y: number;
        width: number;
        height: number;
      }) => { readonly scaleFactor?: number };
      readonly getPrimaryDisplay?: () => { readonly scaleFactor?: number };
    };
  };
  const screenApi = runtime.screen;
  if (screenApi === undefined) return undefined;
  try {
    const rawRect = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(1, Math.round(bounds.width)),
      height: Math.max(1, Math.round(bounds.height)),
    };
    const lookupRect =
      typeof screenApi.screenToDipRect === "function"
        ? screenApi.screenToDipRect(null, rawRect)
        : rawRect;
    const display =
      typeof screenApi.getDisplayMatching === "function"
        ? screenApi.getDisplayMatching(lookupRect)
        : screenApi.getPrimaryDisplay?.();
    const scale = display?.scaleFactor;
    return typeof scale === "number" && Number.isFinite(scale) && scale > 0 ? scale : undefined;
  } catch {
    return undefined;
  }
}

function resolveElectronGlobalShortcut(): DesktopCuaGlobalShortcutAdapter | undefined {
  const runtime = Electron as unknown as {
    readonly globalShortcut?: {
      readonly register?: (accelerator: string, callback: () => void) => boolean;
      readonly unregister?: (accelerator: string) => void;
    };
  };
  if (
    typeof runtime.globalShortcut?.register !== "function" ||
    typeof runtime.globalShortcut?.unregister !== "function"
  ) {
    return undefined;
  }
  const shortcut = runtime.globalShortcut;
  return {
    register: (accelerator, callback) => shortcut.register!(accelerator, callback),
    unregister: (accelerator) => shortcut.unregister!(accelerator),
  };
}

function isElectronGuiRuntimeAvailable(): boolean {
  const runtime = Electron as unknown as {
    readonly app?: { readonly isReady?: () => boolean };
    readonly BrowserWindow?: unknown;
    readonly Tray?: unknown;
    readonly ipcMain?: unknown;
    readonly nativeImage?: unknown;
    readonly screen?: unknown;
  };
  return (
    typeof runtime.BrowserWindow === "function" &&
    typeof runtime.Tray === "function" &&
    typeof runtime.ipcMain === "object" &&
    runtime.ipcMain !== null &&
    typeof runtime.nativeImage === "object" &&
    runtime.nativeImage !== null &&
    typeof runtime.screen === "object" &&
    runtime.screen !== null &&
    typeof runtime.app?.isReady === "function"
  );
}

export const make = Effect.fn("DesktopCuaBridge.make")(function* (
  options?: DesktopCuaBridgeServerOptions,
): Effect.fn.Return<DesktopCuaBridgeServiceShape, DesktopCuaBridgeStartError, Scope.Scope> {
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const runPromise = Effect.runPromiseWith(context);
  const contextSafeStorage = yield* Effect.serviceOption(ElectronSafeStorage.ElectronSafeStorage);
  const resolvedSafeStorage =
    options?.safeStorage ??
    (Option.isSome(contextSafeStorage) ? contextSafeStorage.value : undefined);
  const contextEnvironment = yield* Effect.serviceOption(DesktopEnvironment.DesktopEnvironment);
  const contextElectronWindow = yield* Effect.serviceOption(ElectronWindow.ElectronWindow);
  const resolvedHudPreloadPath = Option.isSome(contextEnvironment)
    ? NodePath.join(contextEnvironment.value.dirname, "cua-hud-preload.cjs")
    : undefined;

  let livePreviewController: DesktopLivePreviewStreamController | undefined;
  let dismissedPreviewKey: string | undefined;

  const closeLivePreview = async (reason?: string): Promise<void> => {
    const controller = livePreviewController;
    if (controller === undefined) return;
    const state = controller.getState();
    if (reason === "user_closed_preview" || reason === "floating_preview_disabled") {
      if (state.session !== undefined) {
        dismissedPreviewKey = `${state.session.controlGeneration}:${state.session.pid}:${state.session.windowId}`;
      }
    }
    await controller.close(reason);
  };

  const macosHelperPath = Option.isSome(contextEnvironment)
    ? resolveMacosCuaLivePreviewBinaryPath({
        platform: contextEnvironment.value.platform,
        isPackaged: contextEnvironment.value.isPackaged,
        resourcesPath: contextEnvironment.value.resourcesPath,
        rootDir: contextEnvironment.value.rootDir,
        arch: contextEnvironment.value.processArch,
      })
    : undefined;

  const resolvedHostOptions: DesktopCuaHostOptions | undefined =
    options?.host !== undefined
      ? undefined
      : {
          ...(macosHelperPath !== undefined
            ? { windowHolder: createMacosWindowHolder(macosHelperPath) }
            : {}),
          ...options?.hostOptions,
          workerEnv: {
            [CUA_MACOS_HELPER_ENV]: macosHelperPath,
            ...options?.hostOptions?.workerEnv,
          },
          excludePids: [...(options?.hostOptions?.excludePids ?? []), process.pid],
          ...(options?.hostOptions?.resolveDisplayScale !== undefined
            ? { resolveDisplayScale: options.hostOptions.resolveDisplayScale }
            : { resolveDisplayScale: resolveElectronDisplayScale }),
          ...(options?.hostOptions?.globalShortcut !== undefined
            ? { globalShortcut: options.hostOptions.globalShortcut }
            : (() => {
                const electronShortcut = resolveElectronGlobalShortcut();
                return electronShortcut !== undefined ? { globalShortcut: electronShortcut } : {};
              })()),
        };

  const handle = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        startDesktopCuaBridgeServerInternal(
          {
            ...options,
            ...(resolvedHostOptions !== undefined ? { hostOptions: resolvedHostOptions } : {}),
            ...(resolvedSafeStorage !== undefined ? { safeStorage: resolvedSafeStorage } : {}),
          },
          runPromise,
          {
            getLivePreview: () => livePreviewController,
            closeLivePreview,
          },
        ),
      catch: (cause) => new DesktopCuaBridgeStartError({ cause }),
    }),
    (bridge) => Effect.promise(() => bridge.dispose()),
  );

  const disclosurePlatform =
    options?.disclosurePlatform ??
    (options?.disableDisclosure !== true && isElectronGuiRuntimeAvailable()
      ? createElectronDisclosurePlatform({
          hudPreloadPath: resolvedHudPreloadPath,
        })
      : undefined);

  if (disclosurePlatform !== undefined) {
    const polling = createPollingWindowWatch(handle.host);
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        createDesktopCuaDisclosureController(handle.host, {
          platform: disclosurePlatform,
          watchWindow:
            macosHelperPath !== undefined
              ? createMacosWindowWatch(macosHelperPath, polling)
              : polling,
        }),
      ),
      (controller) => Effect.sync(() => controller.dispose()),
    );
  }

  const resolvedLivePreviewTransport: DesktopLivePreviewTransport | undefined =
    options?.livePreviewTransport ??
    (options?.disableLivePreview !== true && macosHelperPath !== undefined
      ? createMacosScreenCaptureKitTransport({ binaryPath: macosHelperPath })
      : undefined);

  if (resolvedLivePreviewTransport !== undefined) {
    const emitLivePreviewEvent = (event: DesktopCuaLivePreviewEvent): void => {
      try {
        options?.onLivePreviewEvent?.(event);
      } catch {
        // Isolate observer callback failures.
      }
      if (Option.isSome(contextElectronWindow)) {
        runFork(
          contextElectronWindow.value
            .sendAll(IpcChannels.CUA_LIVE_PREVIEW_EVENT_CHANNEL, event)
            .pipe(Effect.ignore),
        );
      }
    };

    let streamedTarget: DesktopCuaDisclosureTarget | undefined;
    const controller = yield* Effect.acquireRelease(
      Effect.sync(() => {
        let lastBroadcastStatus: string | undefined;
        const created = createDesktopLivePreviewStreamController(handle.host, {
          transport: resolvedLivePreviewTransport,
          onFrame: (frame, session) => {
            lastBroadcastStatus = "streaming";
            // An agent can read a second window while this one streams, so keep this one's details.
            const target = [handle.host.getDisclosureState().target, streamedTarget].find(
              (candidate) =>
                candidate?.pid === session.pid && candidate.windowId === session.windowId,
            );
            streamedTarget = target;
            emitLivePreviewEvent({
              type: "frame",
              leaseId: session.leaseId,
              ...(target?.threadId !== undefined ? { threadId: target.threadId } : {}),
              pid: session.pid,
              windowId: session.windowId,
              ...(target?.appName !== undefined ? { appName: target.appName } : {}),
              ...(target?.windowTitle !== undefined ? { windowTitle: target.windowTitle } : {}),
              mimeType: frame.mimeType,
              dataBase64: frame.dataBase64,
              width: frame.width,
              height: frame.height,
              ...(frame.cornerRadius !== undefined ? { cornerRadius: frame.cornerRadius } : {}),
              timestampMs: frame.timestampMs,
              sequence: frame.sequence,
            });
          },
          onFramesCleared: (reason) => {
            streamedTarget = undefined;
            const state = created.getState();
            lastBroadcastStatus = state.status;
            emitLivePreviewEvent({
              type: "clear",
              status: state.status,
              reason,
            });
          },
        });
        created.subscribeState((state) => {
          if (
            state.status !== "streaming" &&
            state.status !== "starting" &&
            state.status !== "idle" &&
            lastBroadcastStatus !== state.status
          ) {
            lastBroadcastStatus = state.status;
            emitLivePreviewEvent({
              type: "clear",
              status: state.status,
              ...(state.lastReason !== undefined ? { reason: state.lastReason } : {}),
            });
          }
        });
        return created;
      }),
      (created) => Effect.promise(() => created.dispose()),
    );
    livePreviewController = controller;

    // Automatically open the window-filtered live stream whenever the desktop host
    // enters visual observation (`seeing`) on a leased window, without opening a
    // stream for AX-only reads (`reading_controls`).
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        handle.host.subscribeDisclosure((disclosure) => {
          if (disclosure.phase === "stopped" || disclosure.phase === "idle") {
            dismissedPreviewKey = undefined;
            return;
          }
          const streamedThreadId = streamedTarget?.threadId;
          if (
            streamedThreadId !== undefined &&
            disclosure.target?.threadId !== streamedThreadId &&
            disclosure.others?.some((other) => other.target.threadId === streamedThreadId) !== true
          ) {
            void controller.close("agent_finished");
          }
          if (
            disclosure.phase !== "seeing" ||
            disclosure.target === undefined ||
            disclosure.sensitiveReasons.length > 0 ||
            handle.host.pausedForHumanTakeover
          ) {
            return;
          }
          const targetKey = `${disclosure.controlGeneration}:${disclosure.target.pid}:${disclosure.target.windowId}`;
          if (dismissedPreviewKey === targetKey) {
            return;
          }
          const current = controller.getState();
          if (
            (current.status === "starting" || current.status === "streaming") &&
            current.session?.pid === disclosure.target.pid &&
            current.session.windowId === disclosure.target.windowId &&
            current.session.controlGeneration === disclosure.controlGeneration
          ) {
            return;
          }
          void controller
            .openForPreview({
              leaseId: `desktop:${disclosure.target.pid}:${disclosure.target.windowId}`,
              pid: disclosure.target.pid,
              windowId: disclosure.target.windowId,
            })
            .then((result) => {
              if (result.ok || !result.reason.startsWith("stream_start_failed")) return;
              runFork(
                Effect.logWarning("Desktop CUA live preview failed to start", {
                  reason: result.reason,
                }),
              );
            });
        }),
      ),
      (unsubscribe) => Effect.sync(() => unsubscribe()),
    );
  }

  const powerMonitor = yield* Effect.serviceOption(ElectronPowerMonitor.ElectronPowerMonitor);
  if (Option.isSome(powerMonitor)) {
    const pauseOnPowerEvent = (reason: "lock-screen" | "suspend"): void => {
      try {
        if (handle.host.disposed) return;
        const disclosure = handle.host.getDisclosureState();
        // Skip locking idle hosts with no worker or active desktop lease.
        if (!handle.host.workerAlive && !disclosure.active && disclosure.target === undefined) {
          return;
        }
        handle.host.interruptForHumanTakeover({ reason, sensitive: true });
      } catch (error) {
        runFork(
          Effect.logWarning("Desktop CUA bridge failed to pause automation on OS power event", {
            reason,
            error: error instanceof Error ? error.message : String(error),
          }).pipe(Effect.ignore),
        );
      }
    };

    // Locking or sleeping pauses agents and blocks what they can read, and only that pause ends
    // with the unlock or wake. A stop by the user stays.
    yield* powerMonitor.value.onSimpleEvent("lock-screen", () => {
      pauseOnPowerEvent("lock-screen");
    });
    yield* powerMonitor.value.onSimpleEvent("suspend", () => {
      pauseOnPowerEvent("suspend");
    });
    yield* powerMonitor.value.onSimpleEvent("unlock-screen", () => {
      void handle.host.resumeAfterHumanTakeover({ reason: "lock-screen" });
    });
    yield* powerMonitor.value.onSimpleEvent("resume", () => {
      void handle.host.resumeAfterHumanTakeover({ reason: "suspend" });
    });
  }

  return DesktopCuaBridge.of({
    url: handle.url,
    token: handle.token,
    host: handle.host,
    ...(livePreviewController !== undefined ? { livePreview: livePreviewController } : {}),
    closeLivePreview,
  });
});

export const layer = Layer.effect(DesktopCuaBridge, make());

export const layerWith = (options?: DesktopCuaBridgeServerOptions) =>
  Layer.effect(DesktopCuaBridge, make(options));
