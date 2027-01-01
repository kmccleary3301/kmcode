// oxlint-disable effecttsgo/node-builtin-import -- Raw loopback HTTP/WebSocket relay runs outside the Effect runtime.
/**
 * Loopback (`127.0.0.1:0`) Playwright Extension Protocol v2 relay enforcing
 * Origin checks, single-client isolation, and `FilteredChromeRelay` mediation.
 */

import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  FilteredChromeRelay,
  type ChromeAttachedTab,
  type ChromeChildSession,
  type ChromeExtensionTransport,
  type ChromeTabDescriptor,
  type FilteredChromeRelayOptions,
} from "@kmcode/cua-core/chrome";
import {
  isBlockedApprovalUrl,
  partialOutcome,
  refusedOutcome,
  type CuaActionOutcome,
  type CuaTargetRef,
} from "@kmcode/cua-core/contract";

export const PLAYWRIGHT_EXTENSION_ID = "mmlmfjhmonkocbjadbfplnigmagldckm";
export const CHROME_RELAY_PROTOCOL_VERSION = 2;

export interface BuildChromeConnectUrlOptions {
  readonly clientName: string;
  /** Defaults strictly to false (interactive approval; `token` omitted). */
  readonly allowBypassToken?: boolean | undefined;
  readonly bypassToken?: string | undefined;
}

export interface ChromeRelayServerOptions {
  readonly clientId?: string | undefined;
  readonly hostId?: string | undefined;
  /** Defaults strictly to false (interactive approval required). */
  readonly allowBypassToken?: boolean | undefined;
  readonly bypassToken?: string | undefined;
  readonly egressGate?: FilteredChromeRelayOptions["egressGate"];
  readonly protocolVersion?: number | undefined;
  readonly extensionId?: string | undefined;
}

interface CdpCommandMessage {
  readonly id: number;
  readonly sessionId?: string | undefined;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
}

interface CdpErrorPayload {
  readonly code: number;
  readonly message: string;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
}

interface CdpOutboundMessage {
  readonly id?: number | undefined;
  readonly sessionId?: string | undefined;
  readonly method?: string | undefined;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  readonly result?: unknown;
  readonly error?: CdpErrorPayload | undefined;
}

interface ExtensionInboundMessage {
  readonly id?: number | undefined;
  readonly method?: string | undefined;
  readonly params?: ReadonlyArray<unknown> | undefined;
  readonly result?: unknown;
  readonly error?: string | undefined;
}

interface PendingExtensionRpc {
  readonly method: string;
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (reason: unknown) => void;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function isAllowedExtensionOrigin(origin: string): boolean {
  return origin.startsWith("chrome-extension://") && origin.length > "chrome-extension://".length;
}

function rejectHttpUpgrade(
  socket: NodeNet.Socket | import("node:stream").Duplex,
  statusCode: number,
  statusText: string,
  body: string,
): void {
  const payload = Buffer.from(body, "utf8");
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
      "Content-Type: text/plain; charset=utf-8\r\n" +
      `Content-Length: ${payload.byteLength}\r\n` +
      "Connection: close\r\n\r\n",
  );
  socket.write(payload);
  socket.destroy();
}

function formatOutcomeCdpError(outcome: CuaActionOutcome<unknown>): CdpErrorPayload {
  if (outcome.status === "refused") {
    return {
      code: -32000,
      message: `REFUSED(${outcome.refusalCode}): ${outcome.message}`,
      data: {
        status: outcome.status,
        refusalCode: outcome.refusalCode,
        retryable: outcome.retryable,
        ...(outcome.details !== undefined ? { details: outcome.details } : {}),
      },
    };
  }
  if (outcome.status === "unknown") {
    return {
      code: -32001,
      message: `UNKNOWN(${outcome.reason}): ${outcome.message}`,
      data: {
        status: outcome.status,
        reason: outcome.reason,
        prohibitAutoRetry: outcome.prohibitAutoRetry,
        ...(outcome.details !== undefined ? { details: outcome.details } : {}),
      },
    };
  }
  if (outcome.status === "partial") {
    return {
      code: -32002,
      message: `PARTIAL: ${outcome.message}`,
      data: {
        status: outcome.status,
        retryable: outcome.retryable,
      },
    };
  }
  return {
    code: -32000,
    message: "Unexpected non-error outcome",
  };
}

function mapNonDeliveredOutcome<T>(
  outcome: Exclude<CuaActionOutcome<unknown>, { readonly status: "delivered" }>,
): CuaActionOutcome<T> {
  if (outcome.status === "partial") {
    return partialOutcome(outcome.message, {
      nativeStatus: outcome.nativeStatus,
      nativeCode: outcome.nativeCode,
    });
  }
  return outcome;
}

function parseTabIdFromTargetId(targetId: string): number | undefined {
  const match = /^tab-(\d+)$/u.exec(targetId);
  if (match?.[1] === undefined) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

class ExtensionSocketBridge {
  private readonly ws: NodeWS.WebSocket;
  private readonly pending = new Map<number, PendingExtensionRpc>();
  private lastRpcId = 0;

  onEvent?: (method: string, params: ReadonlyArray<unknown>) => void;
  onClose?: (reason: string) => void;

  constructor(ws: NodeWS.WebSocket) {
    this.ws = ws;
    this.ws.on("message", (raw: NodeWS.RawData) => {
      this.handleMessage(raw);
    });
    this.ws.on("close", (_code: number, reason: Buffer) => {
      const text = reason.toString("utf8");
      this.rejectPending(new Error(text.length > 0 ? text : "Extension WebSocket closed"));
      this.onClose?.(text);
    });
    this.ws.on("error", (error: Error) => {
      this.rejectPending(error);
    });
  }

  send(method: string, params: ReadonlyArray<unknown>): Promise<Record<string, unknown>> {
    if (this.ws.readyState !== NodeWS.WebSocket.OPEN) {
      return Promise.reject(
        new Error(`Extension WebSocket is not open (state=${this.ws.readyState})`),
      );
    }
    const id = ++this.lastRpcId;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error: unknown) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close(code = 1000, reason = "Server stopped"): void {
    this.rejectPending(new Error(reason));
    if (
      this.ws.readyState === NodeWS.WebSocket.OPEN ||
      this.ws.readyState === NodeWS.WebSocket.CONNECTING
    ) {
      this.ws.close(code, reason);
    }
  }

  private handleMessage(raw: NodeWS.RawData): void {
    let parsed: ExtensionInboundMessage;
    try {
      parsed = JSON.parse(raw.toString()) as ExtensionInboundMessage;
    } catch {
      this.ws.close(1003, "Malformed JSON from extension");
      return;
    }

    if (typeof parsed.id === "number") {
      const entry = this.pending.get(parsed.id);
      if (entry === undefined) return;
      this.pending.delete(parsed.id);
      if (typeof parsed.error === "string" && parsed.error.length > 0) {
        entry.reject(new Error(`Extension error (${entry.method}): ${parsed.error}`));
      } else {
        entry.resolve(asRecord(parsed.result));
      }
      return;
    }

    if (typeof parsed.method === "string") {
      const params = Array.isArray(parsed.params) ? parsed.params : [];
      this.onEvent?.(parsed.method, params);
    }
  }

  private rejectPending(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
  }
}

export class ChromeRelayServer {
  readonly clientId: string;
  readonly extensionId: string;
  readonly protocolVersion: number;
  readonly cdpPath: string;
  readonly extensionPath: string;
  readonly relay: FilteredChromeRelay;

  private readonly allowBypassToken: boolean;
  private readonly bypassToken: string | undefined;
  private readonly httpServer: NodeHttp.Server;
  private readonly wss: NodeWS.WebSocketServer;

  private boundPort: number | undefined;
  private started = false;
  private stopped = false;

  private extensionConnection: ExtensionSocketBridge | null = null;
  private extensionEverConnected = false;
  private cdpConnection: NodeWS.WebSocket | null = null;
  private autoAttach = false;
  private readonly announcedTabSessions = new Map<number, ChromeAttachedTab>();
  private readonly cdpSessionQueues = new Map<string, Promise<void>>();

  private readySettled = false;
  private readonly readyDeferred = Promise.withResolvers<void>();

  constructor(options: ChromeRelayServerOptions = {}) {
    const uuid = NodeCrypto.randomUUID();
    this.clientId = options.clientId ?? `kmcode-chrome-${uuid}`;
    this.extensionId = options.extensionId ?? PLAYWRIGHT_EXTENSION_ID;
    this.protocolVersion = options.protocolVersion ?? CHROME_RELAY_PROTOCOL_VERSION;
    this.cdpPath = `/cdp/${uuid}`;
    this.extensionPath = `/extension/${uuid}`;
    this.allowBypassToken = options.allowBypassToken === true;
    this.bypassToken = options.bypassToken;

    // Prevent unhandled rejection if stopped before extension connects.
    void this.readyDeferred.promise.catch(() => undefined);

    const transport: ChromeExtensionTransport = {
      sendCommand: (_clientId, method, params) => this.sendExtensionCommand(method, params),
    };

    this.relay = new FilteredChromeRelay({
      clientId: this.clientId,
      hostId: options.hostId ?? "chrome-local",
      transport,
      approvalMode: this.allowBypassToken ? "token" : "interactive",
      allowLaunchTokenBypass: this.allowBypassToken,
      ...(this.allowBypassToken && this.bypassToken !== undefined
        ? { expectedLaunchToken: this.bypassToken }
        : {}),
      ...(options.egressGate !== undefined ? { egressGate: options.egressGate } : {}),
    });

    this.wss = new NodeWS.WebSocketServer({ noServer: true });
    this.httpServer = NodeHttp.createServer(
      (_req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => {
        res.statusCode = 404;
        res.end("Not Found");
      },
    );
    this.httpServer.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  get port(): number {
    if (this.boundPort === undefined) {
      throw new Error("ChromeRelayServer has not been started");
    }
    return this.boundPort;
  }

  wsHost(): string {
    return `ws://127.0.0.1:${this.port}`;
  }

  cdpEndpoint(): string {
    return `${this.wsHost()}${this.cdpPath}`;
  }

  extensionEndpoint(): string {
    return `${this.wsHost()}${this.extensionPath}`;
  }

  /**
   * Builds the CWS Playwright Extension Protocol v2 connect URL.
   * Defaults strictly to interactive approval by omitting `token` unless
   * `allowBypassToken: true` and a non-empty `bypassToken` are explicitly supplied.
   */
  buildConnectUrl(options: BuildChromeConnectUrlOptions): string {
    const url = new URL(`chrome-extension://${this.extensionId}/connect.html`);
    url.searchParams.set("mcpRelayUrl", this.extensionEndpoint());
    url.searchParams.set("client", JSON.stringify({ name: options.clientName }));
    url.searchParams.set("protocolVersion", String(this.protocolVersion));
    if (
      options.allowBypassToken === true &&
      typeof options.bypassToken === "string" &&
      options.bypassToken.length > 0
    ) {
      url.searchParams.set("token", options.bypassToken);
    }
    return url.toString();
  }

  ready(): Promise<void> {
    return this.readyDeferred.promise;
  }

  async start(): Promise<void> {
    if (this.started) return;
    if (this.stopped) {
      throw new Error("ChromeRelayServer cannot be restarted after stop()");
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.httpServer.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        this.httpServer.off("error", onError);
        const address = this.httpServer.address();
        if (typeof address !== "object" || address === null) {
          reject(new Error("Failed to bind loopback address for ChromeRelayServer"));
          return;
        }
        this.boundPort = address.port;
        this.started = true;
        resolve();
      };
      this.httpServer.once("error", onError);
      this.httpServer.once("listening", onListening);
      this.httpServer.listen(0, "127.0.0.1");
    });
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.autoAttach = false;

    this.closeCdpConnection(1000, "Server stopped");
    this.closeExtensionConnection(1000, "Server stopped");
    this.cdpSessionQueues.clear();
    this.rejectReady(new Error("ChromeRelayServer stopped"));

    for (const client of this.wss.clients) {
      client.terminate();
    }

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });

    if (this.started) {
      await new Promise<void>((resolve) => {
        this.httpServer.close(() => resolve());
      });
    }
  }

  private handleUpgrade(
    request: NodeHttp.IncomingMessage,
    socket: import("node:stream").Duplex,
    head: Buffer,
  ): void {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    } catch {
      rejectHttpUpgrade(socket, 400, "Bad Request", "Invalid request URL");
      return;
    }

    const origin = request.headers.origin;

    if (parsedUrl.pathname === this.cdpPath) {
      if (origin !== undefined) {
        rejectHttpUpgrade(
          socket,
          403,
          "Forbidden",
          "Browser Origin header is forbidden on /cdp endpoint",
        );
        return;
      }
      if (this.extensionConnection === null || this.relay.isDisconnected()) {
        rejectHttpUpgrade(socket, 503, "Service Unavailable", "Chrome extension is not connected");
        return;
      }
      if (this.cdpConnection !== null) {
        rejectHttpUpgrade(socket, 409, "Conflict", "Another CDP client is already connected");
        return;
      }
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.handleCdpConnection(ws);
      });
      return;
    }

    if (parsedUrl.pathname === this.extensionPath) {
      if (origin !== undefined && !isAllowedExtensionOrigin(origin)) {
        rejectHttpUpgrade(
          socket,
          403,
          "Forbidden",
          "Only chrome-extension:// or absent Origin is allowed on /extension endpoint",
        );
        return;
      }
      if (this.extensionConnection !== null) {
        rejectHttpUpgrade(
          socket,
          409,
          "Conflict",
          "Another extension connection is already established",
        );
        return;
      }
      if (this.extensionEverConnected) {
        rejectHttpUpgrade(
          socket,
          410,
          "Gone",
          "Extension session already disconnected; stale reacquisition is forbidden",
        );
        return;
      }
      if (this.allowBypassToken) {
        const providedToken = parsedUrl.searchParams.get("token") ?? "";
        const authOutcome = this.relay.authenticateWithLaunchToken(providedToken);
        if (authOutcome.status !== "delivered") {
          rejectHttpUpgrade(socket, 403, "Forbidden", "Invalid launch approval token");
          return;
        }
      }
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.handleExtensionConnection(ws);
      });
      return;
    }

    rejectHttpUpgrade(socket, 404, "Not Found", "Unknown relay endpoint");
  }

  private handleExtensionConnection(ws: NodeWS.WebSocket): void {
    this.extensionEverConnected = true;
    const bridge = new ExtensionSocketBridge(ws);
    this.extensionConnection = bridge;

    bridge.onEvent = (method, params) => {
      this.handleExtensionEvent(method, params);
    };
    bridge.onClose = (reason) => {
      if (this.extensionConnection === bridge) {
        this.extensionConnection = null;
      }
      this.autoAttach = false;
      this.announcedTabSessions.clear();
      this.relay.onExtensionEvent("extension.disconnected", []);
      this.rejectReady(
        new Error(
          reason.length > 0
            ? `Extension disconnected: ${reason}`
            : "Extension disconnected before initialization",
        ),
      );
      this.closeCdpConnection(
        1001,
        reason.length > 0 ? `Extension disconnected: ${reason}` : "Extension disconnected",
      );
    };
  }

  private handleExtensionEvent(method: string, params: ReadonlyArray<unknown>): void {
    if (method === "chrome.tabs.onCreated") {
      this.relay.onExtensionEvent(method, params);
      const tab = params[0] as ChromeTabDescriptor | undefined;
      if (
        this.autoAttach &&
        tab !== undefined &&
        typeof tab.id === "number" &&
        this.relay.listKnownTabs().some((known) => known.id === tab.id)
      ) {
        void this.attachAndAnnounceTab(tab.id).catch(() => undefined);
      }
      return;
    }

    if (method === "chrome.tabs.onUpdated") {
      const tabId = typeof params[0] === "number" ? params[0] : undefined;
      const previouslyAttached =
        tabId !== undefined ? this.announcedTabSessions.get(tabId) : undefined;
      this.relay.onExtensionEvent(method, params);
      if (
        previouslyAttached !== undefined &&
        tabId !== undefined &&
        this.findAttachedTabById(tabId) === undefined
      ) {
        this.emitTabDetached(previouslyAttached);
        void this.sendExtensionCommand("chrome.debugger.detach", [{ tabId }]).catch(
          () => undefined,
        );
      }
      return;
    }

    if (method === "chrome.tabs.onRemoved") {
      const tabId = typeof params[0] === "number" ? params[0] : undefined;
      const previouslyAttached =
        tabId !== undefined ? this.announcedTabSessions.get(tabId) : undefined;
      this.relay.onExtensionEvent(method, params);
      if (previouslyAttached !== undefined) {
        this.emitTabDetached(previouslyAttached);
      }
      return;
    }

    if (method === "chrome.debugger.onDetach") {
      const source = params[0] as { readonly tabId?: number } | undefined;
      const previouslyAttached =
        typeof source?.tabId === "number" ? this.announcedTabSessions.get(source.tabId) : undefined;
      this.relay.onExtensionEvent(method, params);
      if (previouslyAttached !== undefined) {
        this.emitTabDetached(previouslyAttached);
      }
      return;
    }

    if (method === "chrome.debugger.onEvent") {
      const source = params[0] as
        | { readonly tabId?: number; readonly sessionId?: string }
        | undefined;
      const cdpMethod = params[1];
      const cdpParams = asRecord(params[2]);
      this.relay.onExtensionEvent(method, params);
      if (typeof source?.tabId !== "number" || typeof cdpMethod !== "string") return;
      const attached = this.findAttachedTabById(source.tabId);
      if (attached === undefined) return;

      if (cdpMethod === "Target.attachedToTarget") {
        const childSessionId =
          typeof cdpParams["sessionId"] === "string" ? cdpParams["sessionId"] : undefined;
        if (
          childSessionId === undefined ||
          !this.relay
            .listChildSessions(attached.tabId)
            .some((child) => child.sessionId === childSessionId)
        ) {
          return;
        }
      }

      this.sendToCdpClient({
        sessionId: source.sessionId ?? attached.sessionId,
        method: cdpMethod,
        params: cdpParams,
      });
      return;
    }

    if (method === "extension.initialized") {
      this.relay.onExtensionEvent(method, params);
      if (!this.relay.isApproved() && this.relay.approvalMode === "interactive") {
        this.relay.approveInteractiveConnection();
      }
      this.resolveReady();
    }
  }

  private handleCdpConnection(ws: NodeWS.WebSocket): void {
    this.cdpConnection = ws;

    ws.on("message", (raw: NodeWS.RawData) => {
      void this.handleCdpRawMessage(raw);
    });
    ws.on("close", () => {
      if (this.cdpConnection === ws) {
        this.cdpConnection = null;
      }
      this.autoAttach = false;
      this.cdpSessionQueues.clear();
      this.closeExtensionConnection(1000, "CDP client disconnected");
    });
    ws.on("error", () => {
      if (this.cdpConnection === ws) {
        this.cdpConnection = null;
      }
    });
  }

  private async handleCdpRawMessage(raw: NodeWS.RawData): Promise<void> {
    let parsed: CdpCommandMessage;
    try {
      parsed = JSON.parse(raw.toString()) as CdpCommandMessage;
    } catch {
      this.closeCdpConnection(1003, "Malformed JSON from CDP client");
      return;
    }

    if (typeof parsed.id !== "number" || typeof parsed.method !== "string") {
      return;
    }

    const { id, sessionId, method, params } = parsed;
    const queueKey = sessionId ?? "__browser__";
    const previous = this.cdpSessionQueues.get(queueKey) ?? Promise.resolve();
    const run = previous.then(async () => {
      await this.executeSerializedCdpCommand(id, method, params, sessionId);
    });
    const tracked = run.catch(() => undefined);
    this.cdpSessionQueues.set(queueKey, tracked);
    void tracked.finally(() => {
      if (this.cdpSessionQueues.get(queueKey) === tracked) {
        this.cdpSessionQueues.delete(queueKey);
      }
    });
  }

  private async executeSerializedCdpCommand(
    id: number,
    method: string,
    params: Readonly<Record<string, unknown>> | undefined,
    sessionId: string | undefined,
  ): Promise<void> {
    try {
      await this.readyDeferred.promise;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.sendToCdpClient({
        id,
        ...(sessionId !== undefined ? { sessionId } : {}),
        error: formatOutcomeCdpError(refusedOutcome("disconnected", message)),
      });
      return;
    }

    try {
      const outcome = await this.dispatchCdpCommand(method, params, sessionId);
      if (outcome.status === "delivered") {
        this.sendToCdpClient({
          id,
          ...(sessionId !== undefined ? { sessionId } : {}),
          result: outcome.data ?? {},
        });
      } else {
        this.sendToCdpClient({
          id,
          ...(sessionId !== undefined ? { sessionId } : {}),
          error: formatOutcomeCdpError(outcome),
        });
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.sendToCdpClient({
        id,
        ...(sessionId !== undefined ? { sessionId } : {}),
        error: { code: -32000, message },
      });
    }
  }

  private async dispatchCdpCommand(
    method: string,
    params: Readonly<Record<string, unknown>> | undefined,
    sessionId: string | undefined,
  ): Promise<CuaActionOutcome<Record<string, unknown>>> {
    if (this.relay.isDisconnected() || this.extensionConnection === null) {
      return refusedOutcome("disconnected", "Extension service worker disconnected");
    }
    if (!this.relay.isApproved()) {
      return refusedOutcome(
        "approval_required",
        `Interactive approval required before client "${this.clientId}" may access Chrome tabs`,
      );
    }

    if (sessionId === undefined) {
      if (method === "Browser.getVersion") {
        return {
          status: "delivered",
          data: {
            protocolVersion: "1.3",
            product: "Chrome/KMCode-Filtered-Bridge",
            userAgent: "KMCode-ChromeRelayServer/2.0.0",
          },
        };
      }

      if (method === "Browser.setDownloadBehavior") {
        return { status: "delivered", data: {} };
      }

      if (method === "Target.setAutoAttach") {
        this.autoAttach = true;
        const knownTabs = this.relay.listKnownTabs();
        for (const tab of knownTabs) {
          await this.attachAndAnnounceTab(tab.id);
        }
        return { status: "delivered", data: {} };
      }

      if (method === "Target.attachToTarget") {
        return this.handleAttachToTarget(params);
      }

      if (method === "Target.createTarget") {
        return this.handleCreateTarget(params);
      }

      if (method === "Target.closeTarget") {
        return this.handleCloseTarget(params);
      }

      if (method === "Target.getTargetInfo") {
        return this.handleGetTargetInfo(params, undefined);
      }

      return this.relay.sendBrowserCommand(method, params ?? {});
    }

    if (method === "Target.getTargetInfo") {
      return this.handleGetTargetInfo(params, sessionId);
    }

    const resolved = this.resolveAttachedSession(sessionId);
    if (resolved === undefined) {
      return refusedOutcome(
        "unshared_tab",
        `Session "${sessionId}" is not attached to an explicitly shared tab for client "${this.clientId}"`,
        { details: { sessionId, method } },
      );
    }

    const targetRef: CuaTargetRef = {
      surface: "chrome",
      hostId: this.relay.hostId,
      targetId: resolved.attached.targetId,
      controlGeneration: this.relay.getControlGeneration(),
      observationRevision: this.relay.getObservationRevision(),
    };

    return this.relay.sendTabCommand(
      resolved.attached.tabId,
      {
        targetRef,
        method,
        ...(params !== undefined ? { params } : {}),
        ...(resolved.child !== undefined ? { childSessionId: resolved.child.sessionId } : {}),
      },
      { expectedControlGeneration: this.relay.getControlGeneration() },
    );
  }

  private async handleAttachToTarget(
    params: Readonly<Record<string, unknown>> | undefined,
  ): Promise<CuaActionOutcome<Record<string, unknown>>> {
    const targetId = typeof params?.["targetId"] === "string" ? params["targetId"] : undefined;
    const explicitTabId = typeof params?.["tabId"] === "number" ? params["tabId"] : undefined;

    if (targetId !== undefined) {
      const existing = this.relay.listAttachedTabs().find((tab) => tab.targetId === targetId);
      if (existing !== undefined) {
        return { status: "delivered", data: { sessionId: existing.sessionId } };
      }
    }

    const resolvedTabId =
      explicitTabId ?? (targetId !== undefined ? parseTabIdFromTargetId(targetId) : undefined);

    if (resolvedTabId === undefined) {
      return refusedOutcome(
        "unshared_tab",
        `Target "${targetId ?? ""}" was not explicitly approved for client "${this.clientId}"`,
        { details: { targetId: targetId ?? null } },
      );
    }

    const attached = await this.attachAndAnnounceTab(resolvedTabId);
    if (attached.status !== "delivered") {
      return mapNonDeliveredOutcome<Record<string, unknown>>(attached);
    }
    if (attached.data === undefined) {
      return refusedOutcome("target_not_found", `Tab ${resolvedTabId} could not be attached`);
    }

    return { status: "delivered", data: { sessionId: attached.data.sessionId } };
  }

  private async handleCreateTarget(
    params: Readonly<Record<string, unknown>> | undefined,
  ): Promise<CuaActionOutcome<Record<string, unknown>>> {
    const url = typeof params?.["url"] === "string" ? params["url"] : undefined;
    if (url !== undefined && isBlockedApprovalUrl(url)) {
      return this.relay.sendBrowserCommand("Target.createTarget", params ?? {});
    }

    const created = await this.sendExtensionCommand("chrome.tabs.create", [
      url !== undefined ? { url } : {},
    ]);
    const tabId = created["id"];
    if (typeof tabId !== "number") {
      return refusedOutcome("native_refused", "Extension chrome.tabs.create did not return tab id");
    }

    const descriptor: ChromeTabDescriptor = {
      id: tabId,
      url: typeof created["url"] === "string" ? created["url"] : (url ?? "about:blank"),
      title: typeof created["title"] === "string" ? created["title"] : "",
    };
    this.relay.onExtensionEvent("chrome.tabs.onCreated", [descriptor]);

    const attached = await this.attachAndAnnounceTab(tabId);
    if (attached.status !== "delivered") {
      return mapNonDeliveredOutcome<Record<string, unknown>>(attached);
    }
    if (attached.data === undefined) {
      return refusedOutcome("native_refused", `Failed to attach created tab ${tabId}`);
    }

    return { status: "delivered", data: { targetId: attached.data.targetId } };
  }

  private async handleCloseTarget(
    params: Readonly<Record<string, unknown>> | undefined,
  ): Promise<CuaActionOutcome<Record<string, unknown>>> {
    const targetId = typeof params?.["targetId"] === "string" ? params["targetId"] : undefined;
    if (targetId === undefined) {
      return { status: "delivered", data: { success: false } };
    }

    const attached = this.relay.listAttachedTabs().find((tab) => tab.targetId === targetId);
    if (attached === undefined) {
      return { status: "delivered", data: { success: false } };
    }

    await this.sendExtensionCommand("chrome.tabs.remove", [attached.tabId]);
    this.relay.onExtensionEvent("chrome.tabs.onRemoved", [attached.tabId]);
    this.emitTabDetached(attached);
    return { status: "delivered", data: { success: true } };
  }

  private handleGetTargetInfo(
    params: Readonly<Record<string, unknown>> | undefined,
    sessionId: string | undefined,
  ): CuaActionOutcome<Record<string, unknown>> {
    if (sessionId !== undefined) {
      const resolved = this.resolveAttachedSession(sessionId);
      if (resolved === undefined) {
        return refusedOutcome(
          "unshared_tab",
          `Session "${sessionId}" is not attached to an explicitly shared tab`,
          { details: { sessionId } },
        );
      }
      if (resolved.child !== undefined) {
        return {
          status: "delivered",
          data: {
            targetInfo: {
              targetId: resolved.child.targetId,
              type: resolved.child.targetType,
              title: "",
              url: resolved.child.url,
              attached: true,
            },
          },
        };
      }
      return {
        status: "delivered",
        data: {
          targetInfo: {
            targetId: resolved.attached.targetId,
            type: "page",
            title: resolved.attached.title,
            url: resolved.attached.url,
            attached: true,
            browserContextId: resolved.attached.browserContextId ?? "default-browser-context",
          },
        },
      };
    }

    const targetId = typeof params?.["targetId"] === "string" ? params["targetId"] : undefined;
    if (targetId !== undefined) {
      const attached = this.relay.listAttachedTabs().find((tab) => tab.targetId === targetId);
      if (attached === undefined) {
        return refusedOutcome("unshared_tab", `Target "${targetId}" is not attached`, {
          details: { targetId },
        });
      }
      return {
        status: "delivered",
        data: {
          targetInfo: {
            targetId: attached.targetId,
            type: "page",
            title: attached.title,
            url: attached.url,
            attached: true,
            browserContextId: attached.browserContextId ?? "default-browser-context",
          },
        },
      };
    }

    const first = this.relay.listAttachedTabs()[0];
    return {
      status: "delivered",
      data: {
        targetInfo:
          first !== undefined
            ? {
                targetId: first.targetId,
                type: "page",
                title: first.title,
                url: first.url,
                attached: true,
                browserContextId: first.browserContextId ?? "default-browser-context",
              }
            : {
                targetId: "browser",
                type: "browser",
                title: "",
                url: "",
                attached: true,
                browserContextId: "default-browser-context",
              },
      },
    };
  }

  private async attachAndAnnounceTab(tabId: number): Promise<CuaActionOutcome<ChromeAttachedTab>> {
    const existing = this.findAttachedTabById(tabId);
    if (existing !== undefined) {
      if (!this.announcedTabSessions.has(tabId)) {
        this.announceAttachedTab(existing);
      }
      return { status: "delivered", data: existing, nativeStatus: "attached" };
    }

    const outcome = await this.relay.attachTab(tabId);
    if (outcome.status === "delivered" && outcome.data !== undefined) {
      this.announceAttachedTab(outcome.data);
    }
    return outcome;
  }

  private announceAttachedTab(attached: ChromeAttachedTab): void {
    this.announcedTabSessions.set(attached.tabId, attached);
    this.sendToCdpClient({
      method: "Target.attachedToTarget",
      params: {
        sessionId: attached.sessionId,
        targetInfo: {
          targetId: attached.targetId,
          type: "page",
          title: attached.title,
          url: attached.url,
          attached: true,
          browserContextId: attached.browserContextId ?? "default-browser-context",
        },
        waitingForDebugger: false,
      },
    });
  }

  private emitTabDetached(attached: ChromeAttachedTab): void {
    if (!this.announcedTabSessions.delete(attached.tabId)) return;
    this.sendToCdpClient({
      method: "Target.detachedFromTarget",
      params: {
        sessionId: attached.sessionId,
        targetId: attached.targetId,
      },
    });
  }

  private findAttachedTabById(tabId: number): ChromeAttachedTab | undefined {
    return this.relay.listAttachedTabs().find((tab) => tab.tabId === tabId);
  }

  private resolveAttachedSession(
    sessionId: string,
  ):
    | { readonly attached: ChromeAttachedTab; readonly child?: ChromeChildSession | undefined }
    | undefined {
    const direct = this.relay.listAttachedTabs().find((tab) => tab.sessionId === sessionId);
    if (direct !== undefined) {
      return { attached: direct };
    }
    const child = this.relay.listChildSessions().find((entry) => entry.sessionId === sessionId);
    if (child === undefined) return undefined;
    const parent = this.findAttachedTabById(child.parentTabId);
    return parent !== undefined ? { attached: parent, child } : undefined;
  }

  private sendExtensionCommand(
    method: string,
    params: ReadonlyArray<unknown>,
  ): Promise<Record<string, unknown>> {
    if (this.extensionConnection === null) {
      return Promise.reject(new Error("Chrome extension is not connected"));
    }
    return this.extensionConnection.send(method, params);
  }

  private sendToCdpClient(message: CdpOutboundMessage): void {
    if (this.cdpConnection?.readyState === NodeWS.WebSocket.OPEN) {
      this.cdpConnection.send(JSON.stringify(message));
    }
  }

  private closeExtensionConnection(code: number, reason: string): void {
    const conn = this.extensionConnection;
    this.extensionConnection = null;
    conn?.close(code, reason);
  }

  private closeCdpConnection(code: number, reason: string): void {
    const conn = this.cdpConnection;
    this.cdpConnection = null;
    if (
      conn !== null &&
      (conn.readyState === NodeWS.WebSocket.OPEN || conn.readyState === NodeWS.WebSocket.CONNECTING)
    ) {
      conn.close(code, reason);
    }
  }

  private resolveReady(): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.readyDeferred.resolve();
  }

  private rejectReady(error: Error): void {
    if (this.readySettled) return;
    this.readySettled = true;
    this.readyDeferred.reject(error);
  }
}
