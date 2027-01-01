/**
 * Stage 1 Real Logged-In Chrome Protocol v2 isolation bridge for CWS Playwright Extension v0.7.0.
 * Enforces exclusive tab ownership, profile-wide CDP filtering, Link origin blocking, and the 5-rule contract.
 */

import {
  CuaEgressGate,
  LINK_BLOCKED_ORIGINS,
  deliveredOutcome,
  dispatchWithAbortGuard,
  isBlockedApprovalUrl,
  refusedOutcome,
  validateCoordinatePoint,
  validateTargetRef,
  type CuaActionOutcome,
  type CuaCoordinateSpace,
  type CuaDispatchContext,
  type CuaPoint,
  type CuaRawEvidence,
  type CuaTargetRef,
  type ElementFingerprint,
} from "../contract.ts";

export const BLOCKED_BROWSER_CDP_COMMANDS: ReadonlySet<string> = new Set([
  "Storage.getCookies",
  "Storage.setCookies",
  "Storage.clearCookies",
  "Browser.setPermission",
  "Browser.resetPermissions",
  "Browser.getHistograms",
  "Browser.getHistogram",
]);

export type ChromeApprovalMode = "interactive" | "token";

export interface ChromeTabDescriptor {
  readonly id: number;
  readonly url: string;
  readonly title: string;
  readonly groupId?: number | undefined;
}

export interface ChromeChildSession {
  readonly sessionId: string;
  readonly parentTabId: number;
  readonly targetId: string;
  readonly targetType: "iframe" | "other" | "service_worker" | "shared_worker" | "worker";
  readonly url: string;
  readonly attachedGeneration: number;
}

export interface ChromeAttachedTab {
  readonly tabId: number;
  readonly sessionId: string;
  readonly targetId: string;
  readonly browserContextId?: string | undefined;
  readonly url: string;
  readonly title: string;
  readonly attachedGeneration: number;
}

export interface ChromeElementRecord {
  readonly opaqueRef: string;
  readonly rootId?: string | undefined;
  readonly fingerprint: ElementFingerprint;
  readonly bounds?:
    | {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      }
    | undefined;
}

export interface ChromeTabObservation {
  readonly targetRef: CuaTargetRef;
  readonly tabId: number;
  readonly url: string;
  readonly title: string;
  readonly rootId: string;
  readonly elements: ReadonlyArray<ChromeElementRecord>;
  readonly childSessions: ReadonlyArray<ChromeChildSession>;
  readonly evidence: CuaRawEvidence;
}

export interface ChromeExtensionTransport {
  sendCommand(
    clientId: string,
    method: string,
    params: ReadonlyArray<unknown>,
  ): Promise<Record<string, unknown>>;
}

export interface FilteredChromeRelayOptions {
  readonly clientId: string;
  readonly hostId?: string | undefined;
  readonly transport: ChromeExtensionTransport;
  /** Defaults strictly to `"interactive"` (no launch-URL bypass token). */
  readonly approvalMode?: ChromeApprovalMode | undefined;
  /** Must be explicitly set `true` to permit token-based auto-approval. */
  readonly allowLaunchTokenBypass?: boolean | undefined;
  /** Expected token when `approvalMode === "token"` and `allowLaunchTokenBypass === true`. */
  readonly expectedLaunchToken?: string | undefined;
  readonly egressGate?: CuaEgressGate | undefined;
}

export interface ChromeTabActionRequest {
  readonly targetRef: CuaTargetRef;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  readonly point?: CuaPoint | undefined;
  readonly pointUnit?: "logical" | "pixel" | undefined;
  readonly childSessionId?: string | undefined;
}

interface InternalTabObservationState {
  readonly revision: number;
  readonly rootId: string;
  readonly elementsByRef: ReadonlyMap<string, ChromeElementRecord>;
  readonly coordinateSpace?: CuaCoordinateSpace | undefined;
}

function normalizeChildTargetType(raw: unknown): ChromeChildSession["targetType"] {
  if (raw === "iframe") return "iframe";
  if (raw === "worker") return "worker";
  if (raw === "service_worker") return "service_worker";
  if (raw === "shared_worker") return "shared_worker";
  return "other";
}

function extractUrlParam(
  params: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  if (params === undefined) return undefined;
  const candidate = params["url"];
  return typeof candidate === "string" ? candidate : undefined;
}

function extractHostnameSafe(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

export class FilteredChromeRelay {
  readonly clientId: string;
  readonly hostId: string;
  readonly approvalMode: ChromeApprovalMode;
  readonly egressGate: CuaEgressGate;

  private readonly transport: ChromeExtensionTransport;
  private readonly allowLaunchTokenBypass: boolean;
  private readonly expectedLaunchToken: string | undefined;

  private approved = false;
  private disconnected = false;
  private controlGeneration = 1;
  private observationRevision = 0;

  private readonly knownTabs = new Map<number, ChromeTabDescriptor>();
  private readonly attachedTabs = new Map<number, ChromeAttachedTab>();
  private readonly childSessions = new Map<string, ChromeChildSession>();
  private readonly tabObservations = new Map<number, InternalTabObservationState>();
  private readonly blockedEvents: Array<{
    readonly source: string;
    readonly url: string;
    readonly tabId?: number | undefined;
  }> = [];

  constructor(options: FilteredChromeRelayOptions) {
    this.clientId = options.clientId;
    this.hostId = options.hostId ?? "chrome-local";
    this.transport = options.transport;
    this.approvalMode = options.approvalMode ?? "interactive";
    this.allowLaunchTokenBypass = options.allowLaunchTokenBypass === true;
    this.expectedLaunchToken = options.expectedLaunchToken;
    this.egressGate = options.egressGate ?? new CuaEgressGate();
  }

  getControlGeneration(): number {
    return this.controlGeneration;
  }

  getObservationRevision(): number {
    return this.observationRevision;
  }

  isApproved(): boolean {
    return this.approved;
  }

  isDisconnected(): boolean {
    return this.disconnected;
  }

  listKnownTabs(): ReadonlyArray<ChromeTabDescriptor> {
    return [...this.knownTabs.values()];
  }

  listAttachedTabs(): ReadonlyArray<ChromeAttachedTab> {
    return [...this.attachedTabs.values()];
  }

  listChildSessions(parentTabId?: number): ReadonlyArray<ChromeChildSession> {
    const all = [...this.childSessions.values()];
    return parentTabId === undefined
      ? all
      : all.filter((session) => session.parentTabId === parentTabId);
  }

  getBlockedEvents(): ReadonlyArray<{
    readonly source: string;
    readonly url: string;
    readonly tabId?: number | undefined;
  }> {
    return [...this.blockedEvents];
  }

  /**
   * Interactive user approval grant for this connection.
   */
  approveInteractiveConnection(): CuaActionOutcome<{ readonly approved: true }> {
    this.approved = true;
    return deliveredOutcome({
      data: { approved: true },
      nativeStatus: "approved_interactive",
    });
  }

  /**
   * Launch-URL bypass token authentication. Refused by default unless the host
   * explicitly opted in via `approvalMode: "token"` AND `allowLaunchTokenBypass: true`.
   */
  authenticateWithLaunchToken(token: string): CuaActionOutcome<{ readonly approved: true }> {
    if (this.approvalMode !== "token" || !this.allowLaunchTokenBypass) {
      return refusedOutcome(
        "approval_required",
        "Launch-URL token bypass is disabled; interactive per-connection approval is required",
      );
    }

    if (
      this.expectedLaunchToken === undefined ||
      this.expectedLaunchToken.length === 0 ||
      token !== this.expectedLaunchToken
    ) {
      return refusedOutcome("approval_required", "Invalid launch approval token");
    }

    this.approved = true;
    return deliveredOutcome({
      data: { approved: true },
      nativeStatus: "approved_token",
    });
  }

  beginHumanTakeover(options?: { readonly sensitive?: boolean | undefined }): number {
    this.controlGeneration += 1;
    if (options?.sensitive === true) {
      this.egressGate.enterSensitive("human_takeover");
    }
    return this.controlGeneration;
  }

  endHumanTakeover(): number {
    this.egressGate.exitSensitive("human_takeover");
    this.controlGeneration += 1;
    return this.controlGeneration;
  }

  /**
   * Handles incoming Protocol v2 extension events from CWS Playwright Extension v0.7.0.
   */
  onExtensionEvent(method: string, params: ReadonlyArray<unknown>): void {
    if (method === "chrome.tabs.onCreated") {
      const tab = params[0] as ChromeTabDescriptor | undefined;
      if (tab === undefined || typeof tab.id !== "number") return;
      if (isBlockedApprovalUrl(tab.url)) {
        this.blockedEvents.push({
          source: "chrome.tabs.onCreated",
          url: tab.url,
          tabId: tab.id,
        });
        this.knownTabs.delete(tab.id);
        this.revokeTabAttachment(tab.id);
        return;
      }
      this.knownTabs.set(tab.id, tab);
      this.disconnected = false;
      return;
    }

    if (method === "chrome.tabs.onUpdated") {
      const tabId = params[0];
      const changeInfo = params[1] as
        | { readonly url?: string; readonly title?: string }
        | undefined;
      const tabObj = params[2] as ChromeTabDescriptor | undefined;
      if (typeof tabId !== "number") return;
      const nextUrl = changeInfo?.url ?? tabObj?.url;
      if (typeof nextUrl === "string" && isBlockedApprovalUrl(nextUrl)) {
        this.blockedEvents.push({
          source: "chrome.tabs.onUpdated",
          url: nextUrl,
          tabId,
        });
        this.knownTabs.delete(tabId);
        this.revokeTabAttachment(tabId);
        return;
      }
      const existing = this.knownTabs.get(tabId);
      if (existing !== undefined) {
        const updatedUrl = nextUrl ?? existing.url;
        const updatedTitle = changeInfo?.title ?? tabObj?.title ?? existing.title;
        this.knownTabs.set(tabId, {
          ...existing,
          url: updatedUrl,
          title: updatedTitle,
        });
        const attached = this.attachedTabs.get(tabId);
        if (attached !== undefined) {
          this.attachedTabs.set(tabId, {
            ...attached,
            url: updatedUrl,
            title: updatedTitle,
          });
          if (nextUrl !== undefined) {
            this.observationRevision += 1;
            this.egressGate.clearOnNavigation(extractHostnameSafe(nextUrl));
          }
        }
      }
      return;
    }

    if (method === "chrome.tabs.onRemoved") {
      const tabId = params[0];
      if (typeof tabId !== "number") return;
      this.knownTabs.delete(tabId);
      this.revokeTabAttachment(tabId);
      return;
    }

    if (method === "chrome.debugger.onDetach") {
      const source = params[0] as { readonly tabId?: number } | undefined;
      if (source?.tabId === undefined) return;
      this.knownTabs.delete(source.tabId);
      this.revokeTabAttachment(source.tabId);
      return;
    }

    if (method === "chrome.debugger.onEvent") {
      const source = params[0] as { readonly tabId?: number } | undefined;
      const cdpMethod = params[1];
      const cdpParams = params[2] as Record<string, unknown> | undefined;
      if (source?.tabId === undefined || typeof cdpMethod !== "string") return;
      this.handleDebuggerCdpEvent(source.tabId, cdpMethod, cdpParams);
      return;
    }

    if (method === "extension.disconnected") {
      this.disconnected = true;
      this.knownTabs.clear();
      this.attachedTabs.clear();
      this.childSessions.clear();
      this.tabObservations.clear();
      this.controlGeneration += 1;
      return;
    }

    if (method === "extension.initialized") {
      this.disconnected = false;
    }
  }

  /**
   * Attaches exclusively to a tab explicitly announced for this client/thread.
   */
  async attachTab(tabId: number): Promise<CuaActionOutcome<ChromeAttachedTab>> {
    const gateError = this.checkConnectionGate();
    if (gateError !== undefined) return gateError;

    const tab = this.knownTabs.get(tabId);
    if (tab === undefined) {
      return refusedOutcome(
        "unshared_tab",
        `Tab ${tabId} was not explicitly approved for client "${this.clientId}"`,
        { details: { tabId, clientId: this.clientId } },
      );
    }

    if (isBlockedApprovalUrl(tab.url)) {
      this.knownTabs.delete(tabId);
      this.blockedEvents.push({ source: "attachTab", url: tab.url, tabId });
      return refusedOutcome(
        "blocked_origin",
        `Tab ${tabId} points to blocked Stripe Link approval origin: ${tab.url}`,
        { details: { tabId, url: tab.url } },
      );
    }

    try {
      await this.transport.sendCommand(this.clientId, "chrome.debugger.attach", [{ tabId }, "1.3"]);
      const info = await this.transport.sendCommand(this.clientId, "chrome.debugger.sendCommand", [
        { tabId },
        "Target.getTargetInfo",
        {},
      ]);
      const targetInfo = info["targetInfo"] as
        | {
            readonly targetId?: string;
            readonly browserContextId?: string;
            readonly url?: string;
            readonly title?: string;
          }
        | undefined;
      const resolvedUrl = targetInfo?.url ?? tab.url;

      if (isBlockedApprovalUrl(resolvedUrl)) {
        await this.transport
          .sendCommand(this.clientId, "chrome.debugger.detach", [{ tabId }])
          .catch(() => undefined);
        this.knownTabs.delete(tabId);
        this.blockedEvents.push({ source: "attachTab.targetInfo", url: resolvedUrl, tabId });
        return refusedOutcome(
          "blocked_origin",
          `Tab ${tabId} resolved to blocked Stripe Link approval origin: ${resolvedUrl}`,
          { details: { tabId, url: resolvedUrl } },
        );
      }

      // Install tab-scoped network blocklist for Link approval/checkout origins.
      await this.transport
        .sendCommand(this.clientId, "chrome.debugger.sendCommand", [
          { tabId },
          "Network.setBlockedURLs",
          { urls: LINK_BLOCKED_ORIGINS.map((origin) => `${origin}/*`) },
        ])
        .catch(() => undefined);

      const attached: ChromeAttachedTab = {
        tabId,
        sessionId: `${this.clientId}:tab:${tabId}:gen:${this.controlGeneration}`,
        targetId: targetInfo?.targetId ?? `tab-${tabId}`,
        ...(typeof targetInfo?.browserContextId === "string" &&
        targetInfo.browserContextId.length > 0
          ? { browserContextId: targetInfo.browserContextId }
          : {}),
        url: resolvedUrl,
        title: targetInfo?.title ?? tab.title,
        attachedGeneration: this.controlGeneration,
      };
      this.attachedTabs.set(tabId, attached);
      return deliveredOutcome({ data: attached, nativeStatus: "attached" });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return refusedOutcome("native_refused", `Failed to attach tab ${tabId}: ${message}`, {
        nativeStatus: "attach_failed",
      });
    }
  }

  /**
   * ~15-LoC `sendBrowserCommand` isolation filter over Protocol v2 BrowserModel.
   *
   * Rejects profile-wide storage/permission/histogram CDP commands (forcing
   * callers onto tab-scoped `Network.getCookies`) and blocks `Target.createTarget`
   * navigations to any of the 12 `LINK_BLOCKED_ORIGINS`.
   */
  async sendBrowserCommand(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
  ): Promise<CuaActionOutcome<Record<string, unknown>>> {
    const gateError = this.checkConnectionGate();
    if (gateError !== undefined) return gateError;

    if (BLOCKED_BROWSER_CDP_COMMANDS.has(method)) {
      return refusedOutcome(
        "profile_scope_blocked",
        `Browser-wide CDP command "${method}" is blocked on shared Chrome; use tab-scoped Network.getCookies instead`,
        { details: { method } },
      );
    }

    if (method === "Target.createTarget") {
      const url = extractUrlParam(params);
      if (url !== undefined && isBlockedApprovalUrl(url)) {
        this.blockedEvents.push({ source: "Target.createTarget", url });
        return refusedOutcome(
          "blocked_origin",
          `Target.createTarget blocked for Stripe Link approval origin: ${url}`,
          { details: { method, url } },
        );
      }
    }

    const firstAttached = this.attachedTabs.values().next().value;
    if (firstAttached === undefined) {
      return refusedOutcome("target_not_found", `No attached Chrome tab available for ${method}`);
    }

    const result = await this.transport.sendCommand(this.clientId, "chrome.debugger.sendCommand", [
      { tabId: firstAttached.tabId },
      method,
      params,
    ]);
    return deliveredOutcome({ data: result, nativeStatus: "ok" });
  }

  /**
   * Captures an observation snapshot for an attached tab, honoring the engine-local
   * `CuaEgressGate` and bumping `observationRevision`.
   */
  async observeTab(
    tabId: number,
    options?: {
      readonly includeScreenshot?: boolean | undefined;
    },
  ): Promise<CuaActionOutcome<ChromeTabObservation>> {
    const gateError = this.checkConnectionGate();
    if (gateError !== undefined) return gateError;

    const observeCheck = this.egressGate.assertEgressAllowed("observe");
    if (!observeCheck.allowed) return observeCheck.outcome;

    const snapshotCheck = this.egressGate.assertEgressAllowed("snapshot");
    if (!snapshotCheck.allowed) return snapshotCheck.outcome;

    if (options?.includeScreenshot === true) {
      const screenshotCheck = this.egressGate.assertEgressAllowed("screenshot");
      if (!screenshotCheck.allowed) return screenshotCheck.outcome;
    }

    const attached = this.attachedTabs.get(tabId);
    if (attached === undefined) {
      return refusedOutcome("unshared_tab", `Tab ${tabId} is not attached to "${this.clientId}"`);
    }

    const raw = await this.transport.sendCommand(this.clientId, "chrome.debugger.sendCommand", [
      { tabId },
      "DOMSnapshot.captureSnapshot",
      { includeScreenshot: options?.includeScreenshot === true },
    ]);

    this.observationRevision += 1;
    const revision = this.observationRevision;
    const rootId = typeof raw["rootId"] === "string" ? raw["rootId"] : `tab-${tabId}-root`;
    const rawElements = Array.isArray(raw["elements"])
      ? (raw["elements"] as ReadonlyArray<ChromeElementRecord>)
      : [];
    const coordinateSpace = raw["coordinateSpace"] as CuaCoordinateSpace | undefined;
    const rawText =
      typeof raw["text"] === "string" ? this.egressGate.redactText(raw["text"]) : undefined;
    const imageBase64 =
      options?.includeScreenshot === true && typeof raw["imageBase64"] === "string"
        ? raw["imageBase64"]
        : undefined;

    const elementsByRef = new Map<string, ChromeElementRecord>();
    for (const element of rawElements) {
      elementsByRef.set(element.opaqueRef, element);
    }

    this.tabObservations.set(tabId, {
      revision,
      rootId,
      elementsByRef,
      ...(coordinateSpace !== undefined ? { coordinateSpace } : {}),
    });

    const targetRef: CuaTargetRef = {
      surface: "chrome",
      hostId: this.hostId,
      targetId: attached.targetId,
      controlGeneration: this.controlGeneration,
      observationRevision: revision,
      rootId,
    };

    const observation: ChromeTabObservation = {
      targetRef,
      tabId,
      url: attached.url,
      title: attached.title,
      rootId,
      elements: rawElements,
      childSessions: this.listChildSessions(tabId),
      evidence: {
        surface: "chrome",
        hostId: this.hostId,
        targetId: attached.targetId,
        controlGeneration: this.controlGeneration,
        observationRevision: revision,
        rootId,
        ...(coordinateSpace !== undefined ? { coordinateSpace } : {}),
        ...(rawText !== undefined ? { text: rawText } : {}),
        ...(imageBase64 !== undefined ? { imageBase64, imageMimeType: "image/png" } : {}),
        raw,
      },
    };

    return deliveredOutcome({ data: observation, nativeStatus: "observed" });
  }

  /**
   * Executes a tab-scoped CDP action under the full 5-rule adapter-edge contract.
   */
  async sendTabCommand(
    tabId: number,
    request: ChromeTabActionRequest,
    ctx: CuaDispatchContext,
  ): Promise<CuaActionOutcome<Record<string, unknown>>> {
    const gateError = this.checkConnectionGate();
    if (gateError !== undefined) return gateError;

    if (BLOCKED_BROWSER_CDP_COMMANDS.has(request.method)) {
      return refusedOutcome(
        "profile_scope_blocked",
        `Browser-wide CDP command "${request.method}" is blocked on shared Chrome; use tab-scoped Network.getCookies instead`,
        { details: { method: request.method } },
      );
    }

    if (request.method === "Page.navigate" || request.method === "Target.createTarget") {
      const targetUrl = extractUrlParam(request.params);
      if (targetUrl !== undefined && isBlockedApprovalUrl(targetUrl)) {
        this.blockedEvents.push({ source: request.method, url: targetUrl, tabId });
        return refusedOutcome(
          "blocked_origin",
          `${request.method} blocked for Stripe Link approval origin: ${targetUrl}`,
          { details: { method: request.method, url: targetUrl, tabId } },
        );
      }
    }

    if (request.method === "Runtime.evaluate") {
      const evalGate = this.egressGate.assertEgressAllowed("evaluate");
      if (!evalGate.allowed) return evalGate.outcome;
    }

    if (request.method === "Page.captureScreenshot") {
      const screenshotGate = this.egressGate.assertEgressAllowed("screenshot");
      if (!screenshotGate.allowed) return screenshotGate.outcome;
    }

    const attached = this.attachedTabs.get(tabId);
    if (attached === undefined) {
      return refusedOutcome("unshared_tab", `Tab ${tabId} is not attached to "${this.clientId}"`, {
        details: { tabId, clientId: this.clientId },
      });
    }

    if (attached.attachedGeneration !== this.controlGeneration) {
      return refusedOutcome(
        "stale_control_generation",
        `Tab ${tabId} session generation ${attached.attachedGeneration} is stale (current ${this.controlGeneration})`,
      );
    }

    if (request.childSessionId !== undefined) {
      const child = this.childSessions.get(request.childSessionId);
      if (child === undefined || child.parentTabId !== tabId) {
        return refusedOutcome(
          "target_not_found",
          `Child CDP session "${request.childSessionId}" is not attached to tab ${tabId}`,
        );
      }
      if (isBlockedApprovalUrl(child.url)) {
        return refusedOutcome(
          "blocked_origin",
          `Child CDP session "${request.childSessionId}" points to blocked origin: ${child.url}`,
        );
      }
    }

    const observed = this.tabObservations.get(tabId);
    const liveElement =
      request.targetRef.opaqueRef !== undefined
        ? observed?.elementsByRef.get(request.targetRef.opaqueRef)
        : undefined;

    const currentRootId = liveElement?.rootId ?? observed?.rootId;
    const validation = validateTargetRef(request.targetRef, {
      surface: "chrome",
      hostId: this.hostId,
      targetId: attached.targetId,
      controlGeneration: this.controlGeneration,
      observationRevision: observed?.revision ?? this.observationRevision,
      ...(currentRootId !== undefined ? { rootId: currentRootId } : {}),
      ...(liveElement !== undefined
        ? { opaqueRef: liveElement.opaqueRef, fingerprint: liveElement.fingerprint }
        : {}),
    });
    if (!validation.ok) {
      return validation.outcome;
    }

    if (request.point !== undefined) {
      const space = observed?.coordinateSpace;
      if (space === undefined) {
        return refusedOutcome(
          "missing_coordinate_frame",
          `Coordinate click on tab ${tabId} requires a captured coordinate frame first`,
        );
      }
      const pointCheck = validateCoordinatePoint(space, request.point, request.pointUnit);
      if (!pointCheck.ok) {
        return pointCheck.outcome;
      }
    }

    return dispatchWithAbortGuard(
      ctx,
      () => ({
        controlGeneration: this.controlGeneration,
        observationRevision: this.tabObservations.get(tabId)?.revision ?? this.observationRevision,
      }),
      async () => {
        const target =
          request.childSessionId !== undefined
            ? { tabId, sessionId: request.childSessionId }
            : { tabId };
        const result = await this.transport.sendCommand(
          this.clientId,
          "chrome.debugger.sendCommand",
          [target, request.method, request.params ?? {}],
        );

        if (request.method === "Page.navigate") {
          const nextUrl = extractUrlParam(request.params);
          if (nextUrl !== undefined) {
            this.egressGate.clearOnNavigation(extractHostnameSafe(nextUrl));
            this.observationRevision += 1;
          }
        }

        return deliveredOutcome({ data: result, nativeStatus: "ok" });
      },
    );
  }

  private checkConnectionGate() {
    if (this.disconnected) {
      return refusedOutcome("disconnected", "Extension service worker disconnected");
    }
    if (!this.approved) {
      return refusedOutcome(
        "approval_required",
        `Interactive approval required before client "${this.clientId}" may access Chrome tabs`,
      );
    }
    return undefined;
  }

  private revokeTabAttachment(tabId: number): void {
    const hadAttachment = this.attachedTabs.delete(tabId);
    this.tabObservations.delete(tabId);
    for (const [sessionId, child] of this.childSessions) {
      if (child.parentTabId === tabId) {
        this.childSessions.delete(sessionId);
      }
    }
    if (hadAttachment) {
      this.controlGeneration += 1;
    }
  }

  private handleDebuggerCdpEvent(
    parentTabId: number,
    cdpMethod: string,
    cdpParams: Record<string, unknown> | undefined,
  ): void {
    if (cdpMethod === "Target.attachedToTarget" && cdpParams !== undefined) {
      const sessionId = cdpParams["sessionId"];
      const targetInfo = cdpParams["targetInfo"] as
        | { readonly targetId?: string; readonly type?: string; readonly url?: string }
        | undefined;
      if (typeof sessionId !== "string" || targetInfo === undefined) return;
      const url = targetInfo.url ?? "";
      if (isBlockedApprovalUrl(url)) {
        this.blockedEvents.push({
          source: "Target.attachedToTarget",
          url,
          tabId: parentTabId,
        });
        return;
      }
      this.childSessions.set(sessionId, {
        sessionId,
        parentTabId,
        targetId: targetInfo.targetId ?? sessionId,
        targetType: normalizeChildTargetType(targetInfo.type),
        url,
        attachedGeneration: this.controlGeneration,
      });
      this.observationRevision += 1;
      return;
    }

    if (cdpMethod === "Target.detachedFromTarget" && cdpParams !== undefined) {
      const sessionId = cdpParams["sessionId"];
      if (typeof sessionId === "string" && this.childSessions.delete(sessionId)) {
        this.observationRevision += 1;
      }
    }
  }
}
