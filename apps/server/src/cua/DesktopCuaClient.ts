// oxlint-disable effecttsgo/node-builtin-import -- Loopback HTTP client for the Desktop CUA bridge runs inside async CuaService desktop adapter calls.

import * as NodeHttp from "node:http";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  CuaEgressGate,
  FORBIDDEN_DESKTOP_ROUTES,
  dispatchWithAbortGuard,
  isBlockedApprovalUrl,
  refusedOutcome,
  type CuaActionOutcome,
  type CuaCoordinateSpace,
  type CuaCoordinateUnit,
  type CuaDispatchContext,
  type CuaPoint,
  type CuaRawEvidence,
  type CuaRefusedOutcome,
  type CuaTargetRef,
  type DesktopObservation,
  type DesktopObservedElement,
  type DesktopPermissionPreflight,
  type DesktopWindowObservation,
  type EgressStateSnapshot,
  type ElementFingerprint,
} from "@kmcode/cua-core";
import type {
  CuaDriverActionResult,
  CuaDriverAppInfo,
  CuaDriverToolResult,
  CuaDriverWindowBounds,
  CuaDriverWindowInfo,
  DesktopLaunch,
  DesktopLaunchedApp,
  DesktopScroll,
} from "@kmcode/cua-core";

export const DESKTOP_CUA_BRIDGE_URL_ENV = "T3_DESKTOP_CUA_BRIDGE_URL";
export const DESKTOP_CUA_BRIDGE_TOKEN_ENV = "T3_DESKTOP_CUA_BRIDGE_TOKEN";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const FORBIDDEN_ROUTE_SET: ReadonlySet<string> = new Set(FORBIDDEN_DESKTOP_ROUTES);

export type DesktopCuaBridgeAvailabilityStatus =
  | "ready"
  | "not_installed"
  | "permission_required"
  | "unavailable";

export interface DesktopCuaBridgePreflightResult {
  readonly platform: NodeJS.Platform;
  readonly status: DesktopCuaBridgeAvailabilityStatus;
  readonly available: boolean;
  readonly workerAlive: boolean;
  readonly pausedForHumanTakeover: boolean;
  readonly controlGeneration: number;
  readonly permissions: {
    readonly accessibility: boolean | null;
    readonly screenRecording: boolean | null;
    readonly secureEventInputEnabled?: boolean | undefined;
    readonly x11: boolean | null;
    readonly wayland: boolean | null;
    readonly atspi: boolean | null;
  };
  readonly responsibleIdentity?:
    | {
        readonly bundleId?: string | undefined;
        readonly executable?: string | undefined;
        readonly pid?: number | undefined;
      }
    | undefined;
  readonly missingPermissions: ReadonlyArray<string>;
  readonly driverSpecifier?: string | undefined;
  readonly message?: string | undefined;
  readonly rawText?: string | undefined;
}

export interface DesktopCuaBridgeHealthResult {
  readonly status: DesktopCuaBridgeAvailabilityStatus;
  readonly text: string;
  readonly structured?: Readonly<Record<string, unknown>> | undefined;
  readonly message?: string | undefined;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly egressState: EgressStateSnapshot;
}

export interface DesktopCuaBridgeSensitiveLockResult {
  readonly locked: boolean;
  readonly controlGeneration: number;
  readonly egressState: EgressStateSnapshot;
}

export interface DesktopCuaBridgeTakeoverReceipt {
  readonly controlGeneration: number;
  readonly paused: true;
  readonly cancelledRequests: number;
  readonly reason: string;
}

export interface DesktopCuaBridgeResumeReceipt {
  readonly controlGeneration: number;
  readonly paused: false;
}

interface WireDesktopWindowInfo {
  readonly windowId: string | number | bigint;
  readonly pid?: number | undefined;
  readonly appName: string;
  readonly title: string;
  readonly bounds: CuaDriverWindowBounds;
  readonly isOnScreen: boolean;
  readonly zIndex?: string | number | bigint | undefined;
  readonly layer?: number | undefined;
  readonly minimized?: boolean | undefined;
  readonly currentSpaceId?: string | number | bigint | undefined;
  readonly onCurrentSpace?: boolean | undefined;
  readonly spaceIds?: ReadonlyArray<string | number | bigint> | undefined;
  readonly kind?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly url?: string | undefined;
  readonly elevated?: boolean | undefined;
}

interface WireDesktopObservedElement {
  readonly opaqueRef: string;
  readonly elementIndex: string | number | bigint;
  readonly rootId: string;
  readonly fingerprint: ElementFingerprint;
  readonly isPassword: boolean;
  readonly url?: string | undefined;
  readonly frame?: CuaDriverWindowBounds | undefined;
}

interface WireDesktopWindowObservation {
  readonly targetRef: CuaTargetRef;
  readonly pid: number;
  readonly windowId: string | number | bigint;
  readonly rootId: string;
  readonly appName?: string | undefined;
  readonly windowTitle?: string | undefined;
  readonly isFrontmost?: boolean | undefined;
  readonly elements: ReadonlyArray<WireDesktopObservedElement>;
  readonly coordinateSpace?: CuaCoordinateSpace | undefined;
  readonly warning?: string | undefined;
  readonly evidence: CuaRawEvidence;
}

export interface DesktopCuaPreflightSurfaceStatus {
  readonly status: "ready" | "not_installed" | "permission_required" | "error";
  readonly available: boolean;
  readonly hostId: string;
  readonly permissions?: DesktopPermissionPreflight | undefined;
  readonly pausedForHumanTakeover?: boolean | undefined;
  readonly detail?: string | undefined;
}

export interface DesktopCuaAdapterLike {
  readonly hostId: string;
  readonly egressGate: CuaEgressGate;
  getControlGeneration(): number;
  getObservationRevision(): number;
  checkPermissions(signal?: AbortSignal): Promise<DesktopPermissionPreflight>;
  preflightStatus?(signal?: AbortSignal): Promise<DesktopCuaPreflightSurfaceStatus>;
  healthReport(signal?: AbortSignal): Promise<{
    readonly status?: DesktopCuaBridgeAvailabilityStatus | undefined;
    readonly message?: string | undefined;
    readonly text: string;
    readonly structured?: Readonly<Record<string, unknown>> | undefined;
  }>;
  guardRoute(route: string, targetUrl?: string): CuaRefusedOutcome | undefined;
  listApps(signal?: AbortSignal): Promise<CuaActionOutcome<ReadonlyArray<CuaDriverAppInfo>>>;
  listWindows(options?: {
    readonly pid?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<CuaActionOutcome<ReadonlyArray<CuaDriverWindowInfo>>>;
  observeDesktop(options?: {
    readonly maxImageDimension?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<CuaActionOutcome<DesktopObservation>>;
  observeWindow(
    pid: number,
    windowId: bigint,
    options?: {
      readonly includeAccessibilityTree?: boolean | undefined;
      readonly includeScreenshot?: boolean | undefined;
      /** The thread whose agent is looking, so only it shows the live preview. */
      readonly threadId?: string | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<CuaActionOutcome<DesktopWindowObservation>>;
  clickElement(
    ref: CuaTargetRef,
    ctx: CuaDispatchContext,
    options?: {
      readonly deliveryMode?: "background" | "foreground" | undefined;
      readonly verifyLiveState?: boolean | undefined;
    },
  ): Promise<CuaActionOutcome<CuaDriverActionResult>>;
  clickCoordinates(
    ref: CuaTargetRef,
    point: CuaPoint,
    ctx: CuaDispatchContext,
    options?: {
      readonly unit?: CuaCoordinateUnit | undefined;
      readonly deliveryMode?: "background" | "foreground" | undefined;
    },
  ): Promise<CuaActionOutcome<CuaDriverActionResult>>;
  typeText(
    ref: CuaTargetRef,
    text: string,
    ctx: CuaDispatchContext,
    options?: { readonly isSecret?: boolean | undefined },
  ): Promise<CuaActionOutcome<CuaDriverToolResult>>;
  pressKey(
    ref: CuaTargetRef,
    key: string,
    ctx: CuaDispatchContext,
    modifiers?: ReadonlyArray<string>,
  ): Promise<CuaActionOutcome<CuaDriverToolResult>>;
  scroll(
    ref: CuaTargetRef,
    scroll: DesktopScroll,
    ctx: CuaDispatchContext,
  ): Promise<CuaActionOutcome<CuaDriverToolResult>>;
  launchApp(
    launch: DesktopLaunch,
    ctx: CuaDispatchContext,
    options?: { readonly deliveryMode?: "background" | "foreground" | undefined },
  ): Promise<CuaActionOutcome<DesktopLaunchedApp>>;
  invokeMenu(
    ref: CuaTargetRef,
    path: ReadonlyArray<string>,
    ctx: CuaDispatchContext,
    options?: { readonly deliveryMode?: "background" | "foreground" | undefined },
  ): Promise<CuaActionOutcome<CuaDriverToolResult>>;
  beginHumanTakeover(options?: {
    readonly sensitive?: boolean | undefined;
    readonly reason?: string | undefined;
  }): number | Promise<number>;
  endHumanTakeover(): number | Promise<number>;
  /** Ends what the user stopped with Escape or Stop before they wrote this message. */
  endUserStop?(messageSentAtMs: number): Promise<void>;
  setSensitiveLock?(reason?: string): Promise<void>;
  clearSensitiveLock?(reason?: string): Promise<void>;
  /** Ends one thread's use of its window, or everyone's without a thread. */
  endDesktopLease?(reason?: string, threadId?: string): Promise<void>;
  getDisclosureState?(signal?: AbortSignal): Promise<Readonly<Record<string, unknown>> | undefined>;
}

export interface DesktopCuaBridgeClient extends DesktopCuaAdapterLike {
  readonly url: string;
  readonly preflight: (signal?: AbortSignal) => Promise<DesktopCuaBridgePreflightResult>;
  readonly health: (signal?: AbortSignal) => Promise<DesktopCuaBridgeHealthResult>;
  readonly interruptForHumanTakeover: (options?: {
    readonly reason?: string | undefined;
    readonly sensitive?: boolean | undefined;
  }) => Promise<DesktopCuaBridgeTakeoverReceipt>;
  readonly resumeAfterHumanTakeover: (ended: {
    readonly reason?: string | undefined;
    readonly messageSentAtMs?: number | undefined;
  }) => Promise<DesktopCuaBridgeResumeReceipt>;
}

export interface DesktopCuaBridgeClientOptions {
  readonly url: string;
  readonly token: string;
  readonly hostId?: string | undefined;
  readonly egressGate?: CuaEgressGate | undefined;
  readonly requestTimeoutMs?: number | undefined;
}

export type DesktopVaultFetch = (
  input: string | URL,
  init?: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body: string;
    readonly signal?: AbortSignal;
  },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly text: () => Promise<string>;
}>;

export interface DesktopVaultSafeStorageBridgeOptions {
  readonly url: string;
  readonly token: string;
  readonly fetchImpl?: DesktopVaultFetch | undefined;
  readonly requestTimeoutMs?: number | undefined;
}

export interface DesktopVaultSafeStorageBridge {
  readonly isEncryptionAvailable: Effect.Effect<boolean, DesktopCuaBridgeClientError>;
  readonly encryptString: (value: string) => Effect.Effect<Uint8Array, DesktopCuaBridgeClientError>;
  readonly decryptString: (value: Uint8Array) => Effect.Effect<string, DesktopCuaBridgeClientError>;
}

export class DesktopCuaBridgeClientError extends Schema.TaggedError<DesktopCuaBridgeClientError>()(
  "DesktopCuaBridgeClientError",
  {
    detail: Schema.String,
    statusCode: Schema.optional(Schema.Number),
    code: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const isDesktopCuaBridgeClientError = Schema.is(DesktopCuaBridgeClientError);

export function resolveDesktopCuaBridgeConfigFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): { readonly url: string; readonly token: string } | undefined {
  const url = env[DESKTOP_CUA_BRIDGE_URL_ENV]?.trim();
  const token = env[DESKTOP_CUA_BRIDGE_TOKEN_ENV]?.trim();
  if (!url || !token) return undefined;
  return { url, token };
}

function parseRpcEndpoint(rawUrl: string): URL {
  let endpoint: URL;
  try {
    endpoint = new URL("/rpc", rawUrl);
  } catch (cause) {
    throw new DesktopCuaBridgeClientError({
      detail: `Invalid Desktop CUA bridge URL "${rawUrl}"`,
      code: "invalid_url",
      cause,
    });
  }
  if (endpoint.protocol !== "http:" || !LOOPBACK_HOSTNAMES.has(endpoint.hostname)) {
    throw new DesktopCuaBridgeClientError({
      detail: `Desktop CUA bridge URL must target http loopback; refused "${endpoint.origin}"`,
      code: "non_loopback_url",
    });
  }
  return endpoint;
}

function parseBigIntField(raw: string | number | bigint): bigint {
  if (typeof raw === "bigint") return raw;
  if (typeof raw === "number") return BigInt(Math.trunc(raw));
  return BigInt(raw);
}

function deserializeWindowInfo(wire: WireDesktopWindowInfo): CuaDriverWindowInfo {
  return {
    windowId: parseBigIntField(wire.windowId),
    ...(wire.pid !== undefined ? { pid: wire.pid } : {}),
    appName: wire.appName,
    title: wire.title,
    bounds: wire.bounds,
    isOnScreen: wire.isOnScreen,
    ...(wire.zIndex !== undefined ? { zIndex: parseBigIntField(wire.zIndex) } : {}),
    ...(wire.layer !== undefined ? { layer: wire.layer } : {}),
    ...(wire.minimized !== undefined ? { minimized: wire.minimized } : {}),
    ...(wire.currentSpaceId !== undefined
      ? { currentSpaceId: parseBigIntField(wire.currentSpaceId) }
      : {}),
    ...(wire.onCurrentSpace !== undefined ? { onCurrentSpace: wire.onCurrentSpace } : {}),
    ...(wire.spaceIds !== undefined ? { spaceIds: wire.spaceIds.map(parseBigIntField) } : {}),
    ...(wire.kind !== undefined ? { kind: wire.kind } : {}),
    ...(wire.bundleId !== undefined ? { bundleId: wire.bundleId } : {}),
    ...(wire.url !== undefined ? { url: wire.url } : {}),
    ...(wire.elevated !== undefined ? { elevated: wire.elevated } : {}),
  };
}

function deserializeObservedElement(wire: WireDesktopObservedElement): DesktopObservedElement {
  return {
    opaqueRef: wire.opaqueRef,
    elementIndex: parseBigIntField(wire.elementIndex),
    rootId: wire.rootId,
    fingerprint: wire.fingerprint,
    isPassword: wire.isPassword,
    ...(wire.url !== undefined ? { url: wire.url } : {}),
    ...(wire.frame !== undefined ? { frame: wire.frame } : {}),
  };
}

function deserializeWindowObservation(
  wire: WireDesktopWindowObservation,
  egressGate: CuaEgressGate,
): DesktopWindowObservation {
  return {
    targetRef: wire.targetRef,
    pid: wire.pid,
    windowId: parseBigIntField(wire.windowId),
    rootId: wire.rootId,
    ...(wire.appName !== undefined ? { appName: wire.appName } : {}),
    ...(wire.windowTitle !== undefined ? { windowTitle: wire.windowTitle } : {}),
    ...(wire.isFrontmost !== undefined ? { isFrontmost: wire.isFrontmost } : {}),
    elements: wire.elements.map(deserializeObservedElement),
    ...(wire.coordinateSpace !== undefined ? { coordinateSpace: wire.coordinateSpace } : {}),
    ...(wire.warning !== undefined ? { warning: wire.warning } : {}),
    evidence: {
      ...wire.evidence,
      ...(wire.evidence.text !== undefined
        ? { text: egressGate.redactText(wire.evidence.text) }
        : {}),
    },
  };
}

function preflightToPermissions(
  preflight: DesktopCuaBridgePreflightResult,
): DesktopPermissionPreflight {
  return {
    ...(preflight.responsibleIdentity?.bundleId !== undefined
      ? { responsibleBundleId: preflight.responsibleIdentity.bundleId }
      : {}),
    ...(preflight.responsibleIdentity?.executable !== undefined
      ? { responsibleExecutable: preflight.responsibleIdentity.executable }
      : {}),
    ...(preflight.responsibleIdentity?.pid !== undefined
      ? { responsiblePid: preflight.responsibleIdentity.pid }
      : {}),
    accessibility: preflight.permissions.accessibility,
    screenRecording: preflight.permissions.screenRecording,
    ...(preflight.permissions.secureEventInputEnabled !== undefined
      ? { secureEventInputEnabled: preflight.permissions.secureEventInputEnabled }
      : {}),
    x11: preflight.permissions.x11,
    wayland: preflight.permissions.wayland,
    atspi: preflight.permissions.atspi,
    rawText: preflight.rawText ?? preflight.message ?? preflight.status,
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return fallback;
}

function httpErrorCode(statusCode: number): string {
  if (statusCode === 401) return "unauthorized";
  if (statusCode === 503) return "service_unavailable";
  return "http_error";
}

function postLoopbackRpc<TResult>(options: {
  readonly endpoint: URL;
  readonly token: string;
  readonly requestTimeoutMs: number;
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly signal?: AbortSignal | undefined;
}): Promise<TResult> {
  const { endpoint, token, requestTimeoutMs, method, params, signal } = options;

  if (signal?.aborted) {
    return Promise.reject(
      new DesktopCuaBridgeClientError({
        detail: errorMessage(signal.reason, `Desktop CUA RPC "${method}" aborted before dispatch`),
        code: "aborted",
        cause: signal.reason,
      }),
    );
  }

  const bodyBuffer = Buffer.from(
    JSON.stringify({ method, params, timeoutMs: requestTimeoutMs }, (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
    "utf8",
  );

  return new Promise<TResult>((resolve, reject) => {
    let settled = false;
    let onAbort: (() => void) | undefined;

    const cleanup = () => {
      if (signal !== undefined && onAbort !== undefined) {
        signal.removeEventListener("abort", onAbort);
        onAbort = undefined;
      }
    };

    const finishResolve = (value: TResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const finishReject = (error: DesktopCuaBridgeClientError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const req = NodeHttp.request(
      endpoint,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": String(bodyBuffer.byteLength),
          Accept: "application/json",
        },
        timeout: requestTimeoutMs,
      },
      (res) => {
        const chunks: Array<Buffer> = [];
        let totalBytes = 0;

        res.on("data", (rawChunk: Buffer | string) => {
          const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk, "utf8");
          totalBytes += chunk.byteLength;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            res.destroy();
            finishReject(
              new DesktopCuaBridgeClientError({
                detail: `Desktop CUA bridge response exceeded ${MAX_RESPONSE_BYTES} bytes`,
                code: "response_too_large",
              }),
            );
            return;
          }
          chunks.push(chunk);
        });

        res.on("error", (cause) => {
          finishReject(
            new DesktopCuaBridgeClientError({
              detail: `Desktop CUA bridge response failed for "${method}": ${cause.message}`,
              code: "response_error",
              cause,
            }),
          );
        });

        res.on("end", () => {
          if (settled) return;
          const statusCode = res.statusCode ?? 0;
          const rawText = Buffer.concat(chunks, totalBytes).toString("utf8");
          let parsed: unknown;
          try {
            parsed = rawText.length > 0 ? JSON.parse(rawText) : undefined;
          } catch (cause) {
            finishReject(
              new DesktopCuaBridgeClientError({
                detail: `Desktop CUA bridge returned invalid JSON (HTTP ${statusCode})`,
                statusCode,
                code: "invalid_json",
                cause,
              }),
            );
            return;
          }

          if (statusCode < 200 || statusCode >= 300) {
            const serverError =
              isObjectRecord(parsed) && typeof parsed.error === "string"
                ? parsed.error
                : `HTTP ${statusCode}`;
            finishReject(
              new DesktopCuaBridgeClientError({
                detail: `Desktop CUA bridge rejected "${method}": ${serverError}`,
                statusCode,
                code: httpErrorCode(statusCode),
              }),
            );
            return;
          }

          if (!isObjectRecord(parsed) || parsed.ok !== true) {
            const serverError =
              isObjectRecord(parsed) && typeof parsed.error === "string"
                ? parsed.error
                : "Malformed bridge RPC response";
            finishReject(
              new DesktopCuaBridgeClientError({
                detail: `Desktop CUA bridge error for "${method}": ${serverError}`,
                statusCode,
                code: "rpc_error",
              }),
            );
            return;
          }

          finishResolve(parsed.result as TResult);
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(
        new DesktopCuaBridgeClientError({
          detail: `Desktop CUA bridge request "${method}" timed out after ${requestTimeoutMs}ms`,
          code: "timeout",
        }),
      );
    });

    req.on("error", (cause) => {
      if (isDesktopCuaBridgeClientError(cause)) {
        finishReject(cause);
        return;
      }
      if (signal?.aborted) {
        finishReject(
          new DesktopCuaBridgeClientError({
            detail: errorMessage(signal.reason, `Desktop CUA RPC "${method}" aborted`),
            code: "aborted",
            cause: signal.reason ?? cause,
          }),
        );
        return;
      }
      finishReject(
        new DesktopCuaBridgeClientError({
          detail: `Desktop CUA bridge transport error for "${method}": ${cause.message}`,
          code: "transport_error",
          cause,
        }),
      );
    });

    if (signal !== undefined) {
      onAbort = () => {
        req.destroy(
          new DesktopCuaBridgeClientError({
            detail: errorMessage(signal.reason, `Desktop CUA RPC "${method}" aborted`),
            code: "aborted",
            cause: signal.reason,
          }),
        );
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }

    req.end(bodyBuffer);
  });
}

async function postFetchRpc<TResult>(options: {
  readonly fetchImpl: DesktopVaultFetch;
  readonly endpoint: URL;
  readonly token: string;
  readonly requestTimeoutMs: number;
  readonly method: string;
  readonly params: Record<string, unknown>;
}): Promise<TResult> {
  const { fetchImpl, endpoint, token, requestTimeoutMs, method, params } = options;
  const body = JSON.stringify({ method, params, timeoutMs: requestTimeoutMs });
  const response = await fetchImpl(endpoint.toString(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
      Accept: "application/json",
    },
    body,
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  const rawText = await response.text();
  if (Buffer.byteLength(rawText, "utf8") > MAX_RESPONSE_BYTES) {
    throw new DesktopCuaBridgeClientError({
      detail: `Desktop CUA bridge response exceeded ${MAX_RESPONSE_BYTES} bytes`,
      statusCode: response.status,
      code: "response_too_large",
    });
  }
  let parsed: unknown;
  try {
    parsed = rawText.length > 0 ? JSON.parse(rawText) : undefined;
  } catch (cause) {
    throw new DesktopCuaBridgeClientError({
      detail: `Desktop CUA bridge returned invalid JSON (HTTP ${response.status})`,
      statusCode: response.status,
      code: "invalid_json",
      cause,
    });
  }
  if (!response.ok) {
    const serverError =
      isObjectRecord(parsed) && typeof parsed.error === "string"
        ? parsed.error
        : `HTTP ${response.status}`;
    throw new DesktopCuaBridgeClientError({
      detail: `Desktop CUA bridge rejected "${method}": ${serverError}`,
      statusCode: response.status,
      code: httpErrorCode(response.status),
    });
  }
  if (!isObjectRecord(parsed) || parsed.ok !== true) {
    const serverError =
      isObjectRecord(parsed) && typeof parsed.error === "string"
        ? parsed.error
        : "Malformed bridge RPC response";
    throw new DesktopCuaBridgeClientError({
      detail: `Desktop CUA bridge error for "${method}": ${serverError}`,
      statusCode: response.status,
      code: "rpc_error",
    });
  }
  return parsed.result as TResult;
}

export function createDesktopVaultSafeStorageBridge(
  options: DesktopVaultSafeStorageBridgeOptions,
): DesktopVaultSafeStorageBridge {
  const endpoint = parseRpcEndpoint(options.url);
  const token = options.token;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl;

  const callVaultRpc = (
    method: "vaultEncrypt" | "vaultDecrypt",
    params: Record<string, unknown>,
  ): Effect.Effect<unknown, DesktopCuaBridgeClientError> =>
    Effect.tryPromise({
      try: () =>
        fetchImpl !== undefined
          ? postFetchRpc<unknown>({
              fetchImpl,
              endpoint,
              token,
              requestTimeoutMs,
              method,
              params,
            })
          : postLoopbackRpc<unknown>({
              endpoint,
              token,
              requestTimeoutMs,
              method,
              params,
            }),
      catch: (cause) =>
        isDesktopCuaBridgeClientError(cause)
          ? cause
          : new DesktopCuaBridgeClientError({
              detail: `Desktop CUA vault RPC "${method}" failed`,
              code: "transport_error",
              cause,
            }),
    });

  return {
    isEncryptionAvailable: Effect.succeed(token.trim().length > 0),
    encryptString: Effect.fn("DesktopCuaClient.vaultEncrypt")(function* (value: string) {
      const result = yield* callVaultRpc("vaultEncrypt", {
        plaintextBase64: value,
      });
      if (
        !isObjectRecord(result) ||
        typeof result.ciphertextBase64 !== "string" ||
        result.ciphertextBase64.length === 0
      ) {
        return yield* new DesktopCuaBridgeClientError({
          detail: 'Desktop CUA bridge returned invalid "vaultEncrypt" response',
          code: "invalid_response",
        });
      }
      const ciphertext = Uint8Array.from(Buffer.from(result.ciphertextBase64, "base64"));
      if (ciphertext.byteLength === 0) {
        return yield* new DesktopCuaBridgeClientError({
          detail: 'Desktop CUA bridge returned empty "vaultEncrypt" ciphertext',
          code: "invalid_response",
        });
      }
      return ciphertext;
    }),
    decryptString: Effect.fn("DesktopCuaClient.vaultDecrypt")(function* (value: Uint8Array) {
      const ciphertextBase64 = Buffer.from(value).toString("base64");
      const result = yield* callVaultRpc("vaultDecrypt", {
        ciphertextBase64,
      });
      if (!isObjectRecord(result) || typeof result.plaintextBase64 !== "string") {
        return yield* new DesktopCuaBridgeClientError({
          detail: 'Desktop CUA bridge returned invalid "vaultDecrypt" response',
          code: "invalid_response",
        });
      }
      return result.plaintextBase64;
    }),
  };
}

export function createDesktopCuaBridgeClient(
  options: DesktopCuaBridgeClientOptions,
): DesktopCuaBridgeClient {
  const endpoint = parseRpcEndpoint(options.url);
  const token = options.token;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const egressGate = options.egressGate ?? new CuaEgressGate();

  let remoteHostId = options.hostId ?? "desktop-local";
  let controlGeneration = 1;
  let observationRevision = 0;

  const syncControlGeneration = (next: unknown) => {
    if (typeof next === "number" && Number.isFinite(next) && next > controlGeneration) {
      controlGeneration = next;
    }
  };

  const syncGenerationFromOutcome = (outcome: CuaActionOutcome<unknown>) => {
    if (!("details" in outcome)) return;
    const details = outcome.details;
    if (!isObjectRecord(details)) return;
    syncControlGeneration(details.observedControlGeneration);
    syncControlGeneration(details.currentControlGeneration);
    syncControlGeneration(details.controlGeneration);
  };

  const rpc = <TResult>(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<TResult> =>
    postLoopbackRpc<TResult>({
      endpoint,
      token,
      requestTimeoutMs,
      method,
      params,
      signal,
    });

  const preflight = async (signal?: AbortSignal): Promise<DesktopCuaBridgePreflightResult> => {
    const result = await rpc<DesktopCuaBridgePreflightResult>("preflight", {}, signal);
    syncControlGeneration(result.controlGeneration);
    if (result.pausedForHumanTakeover) {
      egressGate.enterSensitive("human_takeover");
    } else {
      egressGate.exitSensitive("human_takeover");
    }
    return result;
  };

  const health = async (signal?: AbortSignal): Promise<DesktopCuaBridgeHealthResult> => {
    const result = await rpc<DesktopCuaBridgeHealthResult>("health", {}, signal);
    syncControlGeneration(result.controlGeneration);
    if (result.observationRevision > observationRevision) {
      observationRevision = result.observationRevision;
    }
    return result;
  };

  const interruptForHumanTakeover: DesktopCuaBridgeClient["interruptForHumanTakeover"] = async (
    takeoverOptions,
  ) => {
    const receipt = await rpc<DesktopCuaBridgeTakeoverReceipt>("interruptForHumanTakeover", {
      ...(takeoverOptions?.reason !== undefined ? { reason: takeoverOptions.reason } : {}),
      ...(takeoverOptions?.sensitive !== undefined ? { sensitive: takeoverOptions.sensitive } : {}),
    });
    syncControlGeneration(receipt.controlGeneration);
    return receipt;
  };

  const resumeAfterHumanTakeover: DesktopCuaBridgeClient["resumeAfterHumanTakeover"] = async (
    ended,
  ) => {
    const receipt = await rpc<DesktopCuaBridgeResumeReceipt>("resumeAfterHumanTakeover", ended);
    syncControlGeneration(receipt.controlGeneration);
    return receipt;
  };

  const readWithBridgeFallback = async <TData>(
    method: string,
    call: () => Promise<CuaActionOutcome<TData>>,
    signal?: AbortSignal,
  ): Promise<CuaActionOutcome<TData>> => {
    try {
      const outcome = await call();
      syncGenerationFromOutcome(outcome);
      return outcome;
    } catch (error) {
      if (signal?.aborted) {
        return refusedOutcome(
          "cancelled",
          errorMessage(signal.reason ?? error, `Desktop "${method}" cancelled`),
        );
      }
      return refusedOutcome(
        "disconnected",
        `Desktop CUA bridge unavailable during "${method}": ${errorMessage(error, "bridge error")}`,
      );
    }
  };

  const dispatchMutation = <TData>(
    ctx: CuaDispatchContext,
    execute: () => Promise<CuaActionOutcome<TData>>,
  ): Promise<CuaActionOutcome<TData>> =>
    dispatchWithAbortGuard(
      ctx,
      () => ({ controlGeneration, observationRevision }),
      async () => {
        const outcome = await execute();
        syncGenerationFromOutcome(outcome);
        return outcome;
      },
    );

  return {
    get hostId() {
      return remoteHostId;
    },
    url: endpoint.origin,
    egressGate,
    getControlGeneration: () => controlGeneration,
    getObservationRevision: () => observationRevision,
    preflight,
    health,
    interruptForHumanTakeover,
    resumeAfterHumanTakeover,

    preflightStatus: async (signal) => {
      try {
        const result = await preflight(signal);
        const permissions = preflightToPermissions(result);
        const mappedStatus = result.status === "unavailable" ? "error" : result.status;
        const detail =
          result.message ??
          (mappedStatus === "permission_required"
            ? `OS permissions required for native desktop control (${result.missingPermissions.join(", ") || "accessibility/screen_recording"}).`
            : undefined);
        return {
          status: mappedStatus,
          available: mappedStatus === "ready" && result.available,
          hostId: remoteHostId,
          permissions,
          ...(result.pausedForHumanTakeover ? { pausedForHumanTakeover: true } : {}),
          ...(detail !== undefined ? { detail } : {}),
        };
      } catch (error) {
        return {
          status: "error",
          available: false,
          hostId: remoteHostId,
          detail: `Desktop CUA bridge preflight failed: ${errorMessage(error, "bridge unreachable")}`,
        };
      }
    },

    checkPermissions: async (signal) => {
      const result = await preflight(signal);
      return preflightToPermissions(result);
    },

    healthReport: async (signal) => {
      const report = await health(signal);
      return {
        status: report.status,
        ...(report.message !== undefined ? { message: report.message } : {}),
        text: report.text,
        ...(report.structured !== undefined ? { structured: report.structured } : {}),
      };
    },

    guardRoute: (route, targetUrl) => {
      if (FORBIDDEN_ROUTE_SET.has(route.toLowerCase())) {
        return refusedOutcome(
          "forbidden_route",
          `Desktop route "${route}" is permanently forbidden by KMCode policy`,
          { details: { route } },
        );
      }
      if (targetUrl !== undefined && isBlockedApprovalUrl(targetUrl)) {
        return refusedOutcome(
          "blocked_origin",
          `Desktop route "${route}" cannot target blocked Stripe Link approval URL: ${targetUrl}`,
          { details: { route, targetUrl } },
        );
      }
      return undefined;
    },

    listApps: (signal) => {
      const gate = egressGate.assertEgressAllowed("observe");
      if (!gate.allowed) return Promise.resolve(gate.outcome);
      return readWithBridgeFallback(
        "listApps",
        () => rpc<CuaActionOutcome<ReadonlyArray<CuaDriverAppInfo>>>("listApps", {}, signal),
        signal,
      );
    },

    listWindows: (listOptions) => {
      const gate = egressGate.assertEgressAllowed("observe");
      if (!gate.allowed) return Promise.resolve(gate.outcome);
      return readWithBridgeFallback(
        "listWindows",
        async () => {
          const outcome = await rpc<CuaActionOutcome<ReadonlyArray<WireDesktopWindowInfo>>>(
            "listWindows",
            listOptions?.pid !== undefined ? { pid: listOptions.pid } : {},
            listOptions?.signal,
          );
          if (outcome.status === "delivered" && outcome.data !== undefined) {
            return {
              ...outcome,
              data: outcome.data.map(deserializeWindowInfo),
            };
          }
          return outcome as CuaActionOutcome<ReadonlyArray<CuaDriverWindowInfo>>;
        },
        listOptions?.signal,
      );
    },

    observeDesktop: () =>
      Promise.resolve(
        refusedOutcome(
          "invalid_argument",
          "Desktop CUA bridge requires pid and windowId for observeWindow; call list_windows first to select a target window",
        ),
      ),

    observeWindow: (pid, windowId, observeOptions) => {
      const observeGate = egressGate.assertEgressAllowed("observe");
      if (!observeGate.allowed) return Promise.resolve(observeGate.outcome);
      const axGate = egressGate.assertEgressAllowed("ax");
      if (!axGate.allowed) return Promise.resolve(axGate.outcome);
      if (observeOptions?.includeScreenshot === true) {
        const shotGate = egressGate.assertEgressAllowed("screenshot");
        if (!shotGate.allowed) return Promise.resolve(shotGate.outcome);
      }

      return readWithBridgeFallback(
        "observeWindow",
        async () => {
          const outcome = await rpc<CuaActionOutcome<WireDesktopWindowObservation>>(
            "observeWindow",
            {
              pid,
              windowId: windowId.toString(),
              ...(observeOptions?.includeAccessibilityTree !== undefined
                ? { includeAccessibilityTree: observeOptions.includeAccessibilityTree }
                : {}),
              ...(observeOptions?.includeScreenshot !== undefined
                ? { includeScreenshot: observeOptions.includeScreenshot }
                : {}),
              ...(observeOptions?.threadId !== undefined
                ? { threadId: observeOptions.threadId }
                : {}),
            },
            observeOptions?.signal,
          );
          if (outcome.status === "delivered" && outcome.data !== undefined) {
            const deserialized = deserializeWindowObservation(outcome.data, egressGate);
            if (deserialized.targetRef.hostId.length > 0) {
              remoteHostId = deserialized.targetRef.hostId;
            }
            syncControlGeneration(deserialized.targetRef.controlGeneration);
            if (deserialized.targetRef.observationRevision > observationRevision) {
              observationRevision = deserialized.targetRef.observationRevision;
            }
            return {
              ...outcome,
              data: deserialized,
            };
          }
          return outcome as CuaActionOutcome<DesktopWindowObservation>;
        },
        observeOptions?.signal,
      );
    },

    clickElement: (ref, ctx, clickOptions) =>
      dispatchMutation(ctx, () =>
        rpc<CuaActionOutcome<CuaDriverActionResult>>(
          "click",
          {
            targetRef: ref,
            ...(clickOptions?.deliveryMode !== undefined
              ? { deliveryMode: clickOptions.deliveryMode }
              : {}),
            ...(clickOptions?.verifyLiveState !== undefined
              ? { verifyLiveState: clickOptions.verifyLiveState }
              : {}),
          },
          ctx.signal,
        ),
      ),

    clickCoordinates: (ref, point, ctx, clickOptions) =>
      dispatchMutation(ctx, () =>
        rpc<CuaActionOutcome<CuaDriverActionResult>>(
          "click",
          {
            targetRef: ref,
            point,
            ...(clickOptions?.unit !== undefined ? { unit: clickOptions.unit } : {}),
            ...(clickOptions?.deliveryMode !== undefined
              ? { deliveryMode: clickOptions.deliveryMode }
              : {}),
          },
          ctx.signal,
        ),
      ),

    typeText: (ref, text, ctx, typeOptions) => {
      if (typeOptions?.isSecret === true) {
        egressGate.markSecretTaint([text]);
      }
      return dispatchMutation(ctx, () =>
        rpc<CuaActionOutcome<CuaDriverToolResult>>(
          "typeText",
          {
            targetRef: ref,
            text,
            ...(typeOptions?.isSecret !== undefined ? { isSecret: typeOptions.isSecret } : {}),
          },
          ctx.signal,
        ),
      );
    },

    pressKey: (ref, key, ctx, modifiers) =>
      dispatchMutation(ctx, () =>
        rpc<CuaActionOutcome<CuaDriverToolResult>>(
          "pressKey",
          {
            targetRef: ref,
            key,
            ...(modifiers !== undefined ? { modifiers: [...modifiers] } : {}),
          },
          ctx.signal,
        ),
      ),

    scroll: (ref, scroll, ctx) =>
      dispatchMutation(ctx, () =>
        rpc<CuaActionOutcome<CuaDriverToolResult>>(
          "scroll",
          { targetRef: ref, ...scroll },
          ctx.signal,
        ),
      ),

    launchApp: (launch, ctx, launchOptions) =>
      dispatchMutation(ctx, () =>
        rpc<CuaActionOutcome<DesktopLaunchedApp>>(
          "launchApp",
          {
            targetRef: {
              surface: "desktop",
              hostId: remoteHostId,
              targetId: "desktop",
              controlGeneration,
              observationRevision,
            } satisfies CuaTargetRef,
            ...launch,
            ...(launchOptions?.deliveryMode !== undefined
              ? { deliveryMode: launchOptions.deliveryMode }
              : {}),
          },
          ctx.signal,
        ),
      ),

    invokeMenu: (ref, path, ctx, menuOptions) =>
      dispatchMutation(ctx, () =>
        rpc<CuaActionOutcome<CuaDriverToolResult>>(
          "invokeMenu",
          {
            targetRef: ref,
            path: [...path],
            ...(menuOptions?.deliveryMode !== undefined
              ? { deliveryMode: menuOptions.deliveryMode }
              : {}),
          },
          ctx.signal,
        ),
      ),

    beginHumanTakeover: async (takeoverOptions) => {
      controlGeneration += 1;
      if (takeoverOptions?.sensitive === true) {
        egressGate.enterSensitive("human_takeover");
      }
      try {
        const receipt = await interruptForHumanTakeover({
          reason: takeoverOptions?.reason ?? "human_takeover",
          ...(takeoverOptions?.sensitive !== undefined
            ? { sensitive: takeoverOptions.sensitive }
            : {}),
        });
        return receipt.controlGeneration;
      } catch {
        return controlGeneration;
      }
    },

    endHumanTakeover: async () => {
      egressGate.exitSensitive("human_takeover");
      controlGeneration += 1;
      try {
        const receipt = await resumeAfterHumanTakeover({ reason: "human_takeover" });
        return receipt.controlGeneration;
      } catch {
        return controlGeneration;
      }
    },

    endUserStop: async (messageSentAtMs) => {
      try {
        await resumeAfterHumanTakeover({ messageSentAtMs });
      } catch {
        // The stop lives in the desktop app, so one that does not answer has none to end.
      }
    },

    setSensitiveLock: async (reason) => {
      egressGate.enterSensitive(reason);
      try {
        const result = await rpc<DesktopCuaBridgeSensitiveLockResult>(
          "setSensitiveLock",
          reason !== undefined ? { reason } : {},
        );
        syncControlGeneration(result.controlGeneration);
      } catch {
        // Local egress gate remains locked even if the bridge is unreachable.
      }
    },

    clearSensitiveLock: async (reason) => {
      egressGate.exitSensitive(reason);
      try {
        const result = await rpc<DesktopCuaBridgeSensitiveLockResult>(
          "clearSensitiveLock",
          reason !== undefined ? { reason } : {},
        );
        syncControlGeneration(result.controlGeneration);
      } catch {
        // Local egress gate updated; bridge clear is best-effort when disconnected.
      }
    },

    endDesktopLease: async (reason, threadId) => {
      try {
        const result = await rpc<unknown>("endDesktopLease", {
          ...(reason !== undefined ? { reason } : {}),
          ...(threadId !== undefined ? { threadId } : {}),
        });
        if (isObjectRecord(result)) {
          syncControlGeneration(result.controlGeneration);
        }
      } catch (error) {
        if (
          isDesktopCuaBridgeClientError(error) &&
          (error.statusCode === 400 ||
            error.code === "service_unavailable" ||
            error.code === "transport_error")
        ) {
          return;
        }
        throw error;
      }
    },

    getDisclosureState: async (signal) => {
      try {
        const result = await rpc<unknown>("getDisclosureState", {}, signal);
        if (!isObjectRecord(result)) return undefined;
        syncControlGeneration(result.controlGeneration);
        return result;
      } catch (error) {
        if (
          isDesktopCuaBridgeClientError(error) &&
          (error.statusCode === 400 ||
            error.code === "service_unavailable" ||
            error.code === "transport_error" ||
            error.code === "timeout" ||
            error.code === "response_error")
        ) {
          return undefined;
        }
        throw error;
      }
    },
  };
}
