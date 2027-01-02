/**
 * Live KM-CUA runtime service composing `@kmcode/cua-core` primitives
 * (`SessionInputArbiter`, `AxTreeDiffStore`, `CuaToolCatalog`, `NativeDesktopAdapter`,
 * `FilteredChromeRelay`, `CuaBatchRunner`) with KMCode's browser, mobile, and secret services.
 */

import {
  AxTreeDiffStore,
  CuaBatchRunner,
  CuaEgressGate,
  CuaToolCatalog,
  NativeDesktopAdapter,
  SessionInputArbiter,
  deliveredOutcome,
  extractStrippedRef,
  formatActionReceipt,
  formatArbiterTargetKey,
  formatSelfTeachingError,
  isBatchContinuableUnverifiableStep,
  isBlockedApprovalUrl,
  partialOutcome,
  refusedOutcome,
  sanitizeSurrogates,
  shedOutputToBudget,
  unknownOutcome,
  utf8ByteLength,
  type ActionReceiptMeta,
  type ArbiterTargetDescriptor,
  type ArbiterTargetState,
  type AxNode,
  type AxTreeObservationResult,
  type AxTreeSnapshot,
  type CuaActionOutcome,
  type CuaBatchExecutor,
  type CuaBatchFinalObserveOptions,
  type CuaBatchLiveState,
  type CuaBatchObservedElement,
  type CuaBatchResult,
  type CuaBatchStep,
  type CuaBatchStepDispatchContext,
  type CuaCoordinateUnit,
  type CuaRefusalCode,
  type CuaSurface,
  type CuaTargetRef,
  type CuaTopicName,
  type DesktopPermissionPreflight,
  type DesktopWindowObservation,
  type EgressStateSnapshot,
  type FilteredChromeRelay,
  type ObserveTreeOptions,
  type OutputSectionName,
  type OutputSectionsInput,
  type ReleaseTargetResult,
  type SessionCleanupReport,
  type TargetReleaseDisposition,
} from "@kmcode/cua-core";
import {
  DeviceHostId,
  DeviceId,
  LOCAL_DEVICE_HOST_ID,
  PreviewTabId,
  SecretRef,
  type CuaChromeApprovalMode,
  type PreviewAutomationError,
  type PreviewAutomationOperation,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type ProjectId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { MobileActionResult, MobileAgentAction } from "../device/DeviceActionRunner.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ServerBrowserPage from "../preview/ServerBrowserPage.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ChromeRelayServer } from "./ChromeRelayServer.ts";
import {
  createDesktopCuaBridgeClient,
  resolveDesktopCuaBridgeConfigFromEnv,
  type DesktopCuaAdapterLike,
  type DesktopCuaBridgeClient,
} from "./DesktopCuaClient.ts";

export type DesktopAvailabilityStatus = "ready" | "not_installed" | "permission_required" | "error";

export interface CuaDesktopSurfaceStatus {
  readonly status: DesktopAvailabilityStatus;
  readonly available: boolean;
  readonly hostId: string;
  readonly permissions?: DesktopPermissionPreflight | undefined;
  readonly pausedForHumanTakeover?: boolean | undefined;
  readonly detail?: string | undefined;
}

export interface CuaTurnTargetActivity {
  readonly surface: CuaSurface;
  readonly targetId: string;
  readonly label: string;
  readonly viewed: boolean;
  readonly controlled: boolean;
  readonly observations: number;
  readonly actions: number;
}

export interface CuaTurnActivitySummary {
  readonly sessionId: string;
  readonly targets: ReadonlyArray<CuaTurnTargetActivity>;
  readonly totalObservations: number;
  readonly totalActions: number;
  readonly humanTakeovers: number;
  readonly sensitivePauses: number;
  readonly receipt: string;
}

export interface CuaSessionCleanupReport extends SessionCleanupReport {
  readonly turnActivity?: CuaTurnActivitySummary | undefined;
  readonly turnReceipt?: string | undefined;
}

export interface CuaStatusSnapshot {
  readonly surfaces: {
    readonly browser: {
      readonly available: boolean;
      readonly sensitiveLocked: boolean;
    };
    readonly chrome: {
      readonly available: boolean;
      readonly relayCount: number;
      readonly attachedTabCount: number;
    };
    readonly desktop: CuaDesktopSurfaceStatus;
    readonly mobile: {
      readonly available: boolean;
      readonly hostStatus?: string | undefined;
      readonly openSessionCount: number;
    };
    readonly vault: {
      readonly available: boolean;
    };
  };
  readonly egress: EgressStateSnapshot;
  readonly leases: ReadonlyArray<ArbiterTargetState>;
  readonly docTopics: ReadonlyArray<CuaTopicName>;
  readonly familyMap?: string | undefined;
  readonly lastTurnReceipt?: CuaTurnActivitySummary | undefined;
}

export interface CuaDocsResult {
  readonly ok: boolean;
  readonly topic: string;
  readonly title: string;
  readonly bytes: number;
  readonly content: string;
  readonly availableTopics: ReadonlyArray<string>;
}

export interface CuaRunBatchInput {
  readonly surface: CuaSurface;
  readonly steps: ReadonlyArray<CuaBatchStep>;
  readonly sessionId: string;
  readonly targetId?: string | undefined;
  readonly hostId?: string | undefined;
  readonly osSessionId?: string | undefined;
  readonly pid?: number | undefined;
  readonly windowId?: string | bigint | undefined;
  readonly tabId?: number | string | undefined;
  readonly observerId?: string | undefined;
  readonly targetRef?: CuaTargetRef | undefined;
  readonly expectedControlGeneration?: number | undefined;
  readonly expectedObservationRevision?: number | undefined;
  readonly finalObserve?: boolean | CuaBatchFinalObserveOptions | undefined;
  readonly forceFullDiff?: boolean | undefined;
  readonly scope?: McpInvocationContext.McpThreadInvocationScope | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface CuaAxDiffSummary {
  readonly mode: "full" | "diff";
  readonly revision: number;
  readonly baseRevision?: number | undefined;
  readonly fallbackReason?: string | undefined;
  readonly text: string;
}

export interface CuaRunBatchResult {
  readonly surface: CuaSurface;
  readonly targetKey: string;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly outcome: CuaBatchResult["outcome"];
  readonly committedSteps: number;
  readonly totalSteps: number;
  readonly failedStepIndex?: number | undefined;
  readonly ambiguousStepIndex?: number | undefined;
  readonly prohibitAutoRetry: boolean;
  readonly stepReceipts: CuaBatchResult["stepReceipts"];
  readonly finalObservation?: unknown;
  readonly finalObservationSuppressed: boolean;
  readonly finalObservationSuppressionOutcome?:
    | CuaBatchResult["finalObservationSuppressionOutcome"]
    | undefined;
  readonly sensitiveSuppressed: boolean;
  readonly axDiff?: CuaAxDiffSummary | undefined;
  readonly receipt: string;
}

export type CuaDesktopActionName =
  | "permissions"
  | "health"
  | "list_apps"
  | "list_windows"
  | "observe"
  | "click"
  | "type"
  | "press"
  | "scroll"
  | "launch"
  | "invoke_menu"
  | "takeover"
  | "release";

export interface CuaDesktopActionInput {
  readonly action: CuaDesktopActionName;
  readonly sessionId: string;
  readonly hostId?: string | undefined;
  readonly osSessionId?: string | undefined;
  readonly pid?: number | undefined;
  readonly windowId?: string | bigint | undefined;
  readonly targetId?: string | undefined;
  readonly ref?: string | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  readonly pointUnit?: CuaCoordinateUnit | undefined;
  readonly text?: string | undefined;
  readonly secretRef?: string | undefined;
  readonly key?: string | undefined;
  readonly modifiers?: ReadonlyArray<string> | undefined;
  readonly path?: ReadonlyArray<string> | undefined;
  readonly deltaX?: number | undefined;
  readonly deltaY?: number | undefined;
  readonly name?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly urls?: ReadonlyArray<string> | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly newInstance?: boolean | undefined;
  readonly deliveryMode?: "background" | "foreground" | undefined;
  readonly includeScreenshot?: boolean | undefined;
  readonly forceFullDiff?: boolean | undefined;
  readonly expectedControlGeneration?: number | undefined;
  readonly expectedObservationRevision?: number | undefined;
  readonly rootId?: string | undefined;
  readonly sensitive?: boolean | undefined;
  readonly disposition?: TargetReleaseDisposition | undefined;
  readonly route?: string | undefined;
  readonly targetUrl?: string | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly scope?: McpInvocationContext.McpThreadInvocationScope | undefined;
  readonly observerId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface CuaDesktopActionResult {
  readonly action: CuaDesktopActionName;
  readonly targetKey: string;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly outcome: CuaActionOutcome;
  readonly sensitiveSuppressed: boolean;
  readonly desktopStatus?: DesktopAvailabilityStatus | undefined;
  readonly axDiff?: CuaAxDiffSummary | undefined;
  readonly receipt: string;
}

export type CuaChromeActionName =
  | "start"
  | "status"
  | "list_tabs"
  | "takeover"
  | "release"
  | "stop";

export interface CuaChromeActionInput {
  readonly action: CuaChromeActionName;
  readonly sessionId: string;
  readonly sessionKey?: string | undefined;
  readonly hostId?: string | undefined;
  readonly clientName?: string | undefined;
  readonly sensitive?: boolean | undefined;
  readonly disposition?: TargetReleaseDisposition | undefined;
  readonly scope?: McpInvocationContext.McpThreadInvocationScope | undefined;
  readonly observerId?: string | undefined;
}

export interface CuaChromeActionResult {
  readonly action: CuaChromeActionName;
  readonly sessionKey: string;
  readonly targetKey: string;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly outcome: CuaActionOutcome;
  readonly sensitiveSuppressed: boolean;
  readonly receipt: string;
}

export interface CuaTakeoverResult {
  readonly targetKey: string;
  readonly controlGeneration: number;
  readonly rejectedQueuedCount: number;
  readonly sensitiveLocked: boolean;
}

export interface CuaBrowserBridge {
  readonly getLiveState?: (() => Promise<CuaBatchLiveState> | CuaBatchLiveState) | undefined;
  readonly executeStep: (
    step: CuaBatchStep,
    ctx: CuaBatchStepDispatchContext,
    meta: {
      readonly targetId: string;
      readonly egressGate: CuaEgressGate;
      readonly consumeSecret: (secretRef: string) => Promise<CuaActionOutcome<string>>;
    },
  ) => Promise<CuaActionOutcome>;
  readonly observe?: (
    options: CuaBatchFinalObserveOptions,
    ctx: CuaBatchStepDispatchContext,
    meta: { readonly targetId: string; readonly egressGate: CuaEgressGate },
  ) => Promise<CuaActionOutcome>;
}

export interface MakeCuaServiceOptions {
  readonly hostId?: string | undefined;
  readonly osSessionId?: string | undefined;
  readonly desktopAdapter?: DesktopCuaAdapterLike | undefined;
  readonly loadDesktopAdapter?: (() => Promise<DesktopCuaAdapterLike>) | undefined;
  readonly desktopBridgeClient?: DesktopCuaBridgeClient | undefined;
  readonly desktopBridgeUrl?: string | undefined;
  readonly desktopBridgeToken?: string | undefined;
  readonly browserBridge?: CuaBrowserBridge | undefined;
  readonly egressGate?: CuaEgressGate | undefined;
  readonly maxAxSnapshotsPerTarget?: number | undefined;
  readonly previewBroker?: PreviewAutomationBroker.PreviewAutomationBroker["Service"] | undefined;
  readonly serverBrowser?: ServerBrowser.ServerBrowser["Service"] | undefined;
  readonly deviceService?: DeviceService.DeviceService["Service"] | undefined;
  readonly secretRequests?: SecretRequests.SecretRequests["Service"] | undefined;
  readonly threadManagement?:
    | ThreadManagementService.ThreadManagementService["Service"]
    | undefined;
  readonly serverSettings?: ServerSettings.ServerSettingsService["Service"] | undefined;
  readonly previewAgentActivity?: PreviewAgentActivity.PreviewAgentActivity["Service"] | undefined;
  readonly onTurnCleanup?: ((report: CuaSessionCleanupReport) => void) | undefined;
}

export interface CuaServiceShape {
  readonly status: (options?: {
    readonly includeFamilyMap?: boolean | undefined;
    readonly sessionId?: string | undefined;
  }) => Effect.Effect<CuaStatusSnapshot>;
  readonly runBatch: (input: CuaRunBatchInput) => Effect.Effect<CuaRunBatchResult>;
  readonly desktopAction: (input: CuaDesktopActionInput) => Effect.Effect<CuaDesktopActionResult>;
  readonly chromeAction: (input: CuaChromeActionInput) => Effect.Effect<CuaChromeActionResult>;
  readonly getDocs: (topic?: string) => Effect.Effect<CuaDocsResult>;
  readonly takeHumanControl: (
    target: ArbiterTargetDescriptor,
    options?: {
      readonly sensitive?: boolean | undefined;
      readonly sessionId?: string | undefined;
    },
  ) => Effect.Effect<CuaTakeoverResult>;
  readonly releaseTarget: (
    target: ArbiterTargetDescriptor,
    disposition: TargetReleaseDisposition,
  ) => Effect.Effect<ReleaseTargetResult>;
  /** The user wrote a message, which ends a stop they put on desktop computer use before it. */
  readonly onUserMessage: (sentAtMs: number) => Effect.Effect<void>;
  readonly onTurnEnded: (sessionId: string) => Effect.Effect<CuaSessionCleanupReport>;
  readonly onRunCancelled: (sessionId: string) => Effect.Effect<CuaSessionCleanupReport>;
  readonly getLastTurnReceipt: (
    sessionId: string,
  ) => Effect.Effect<CuaTurnActivitySummary | undefined>;
  readonly registerChromeRelay: (
    sessionKey: string,
    relay: FilteredChromeRelay,
  ) => Effect.Effect<void>;
  readonly unregisterChromeRelay: (sessionKey: string) => Effect.Effect<void>;
  readonly observeAxDiff: (
    snapshot: AxTreeSnapshot,
    observerId: string,
    options?: ObserveTreeOptions,
  ) => Effect.Effect<AxTreeObservationResult>;
  readonly enterSensitive: (
    reason?: string,
    targetKey?: string,
    sessionId?: string,
  ) => Effect.Effect<void>;
  readonly exitSensitive: (reason?: string, targetKey?: string) => Effect.Effect<void>;
}

export class CuaService extends Context.Service<CuaService, CuaServiceShape>()(
  "t3/cua/CuaService",
) {}

type DesktopLoadedState =
  | { readonly kind: "ready"; readonly adapter: DesktopCuaAdapterLike }
  | { readonly kind: "not_installed"; readonly detail: string }
  | { readonly kind: "error"; readonly detail: string };

type DesktopLoadState = { readonly kind: "unloaded" } | DesktopLoadedState;

interface TrackedBrowserState {
  observationRevision: number;
  rootId: string;
  url?: string | undefined;
  elements: Map<string, CuaBatchObservedElement>;
  tabId?: PreviewTabId | undefined;
}

interface TrackedDesktopWindow {
  readonly pid: number;
  readonly windowId: bigint;
  readonly targetId: string;
  readonly appName?: string | undefined;
  observationRevision: number;
  rootId: string;
  url?: string | undefined;
  elements: Map<string, CuaBatchObservedElement>;
}

interface MutableTurnTargetActivity {
  readonly surface: CuaSurface;
  readonly targetId: string;
  label: string;
  viewed: boolean;
  controlled: boolean;
  observations: number;
  actions: number;
}

interface MutableSessionTurnLedger {
  readonly targets: Map<string, MutableTurnTargetActivity>;
  humanTakeovers: number;
  sensitivePauses: number;
  touchedDesktop: boolean;
}

interface OwnedChromeRelayEntry {
  readonly sessionKey: string;
  readonly sessionId: string;
  readonly hostId: string;
  readonly targetKey: string;
  readonly server: ChromeRelayServer;
  readonly connectUrl: string;
  readonly approvalMode: CuaChromeApprovalMode;
}

const MAX_CUA_OBSERVATION_BYTES = 20_000;
const MAX_CUA_RECEIPT_BYTES = 4_096;
const MAX_CUA_STRING_BYTES = 16_000;
const MAX_CUA_URL_TITLE_BYTES = 2_048;
const MAX_LAST_TURN_RECEIPTS = 64;
const MAX_DESKTOP_WINDOW_LABELS = 256;
const MAX_RECEIPT_TARGET_LABEL_CHARS = 64;
const MAX_RECEIPT_TARGETS_LISTED = 4;
const DEFAULT_RECEIPT_REDACTION_GATE = new CuaEgressGate();

function defaultTargetLabelForSurface(surface: CuaSurface): string {
  switch (surface) {
    case "desktop":
      return "Desktop";
    case "chrome":
      return "Chrome";
    case "browser":
      return "Preview browser";
    case "mobile":
      return "Mobile device";
  }
}

function isGenericSurfaceLabel(label: string, surface: CuaSurface): boolean {
  return label === defaultTargetLabelForSurface(surface);
}

function sanitizeTurnTargetLabel(
  rawLabel: string,
  surface: CuaSurface,
  gates?: ReadonlyArray<CuaEgressGate>,
): string {
  let clean = sanitizeSurrogates(rawLabel);
  clean = DEFAULT_RECEIPT_REDACTION_GATE.redactText(clean);
  if (gates !== undefined) {
    for (const gate of gates) {
      clean = gate.redactText(clean);
    }
  }
  clean = clean
    // Never include URLs (paths, query strings, auth params) in human turn receipts.
    .replace(/\b(?:https?|file|chrome-extension|chrome):\/\/\S+|\b(?:about|data):\S+/giu, "")
    // Strip bearer tokens or explicit credential key/value pairs.
    .replace(/\bBearer\s+\S+/giu, "")
    .replace(/\b(?:password|passwd|secret|token|api[-_]?key)\s*[:=]\s*\S+/giu, "")
    // Strip any redacted fragments left behind by egress redaction.
    .replace(/\b[A-Za-z0-9_-]+:\s*\[REDACTED\]/gu, "")
    .replace(/\[REDACTED\]/gu, "")
    // Remove control characters and empty parentheses left after stripping URLs/secrets.
    .replace(/[\u0000-\u001F\u007F]/gu, " ")
    .replace(/\(\s*\)/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

  if (clean.length === 0) {
    return defaultTargetLabelForSurface(surface);
  }
  if (clean.length > MAX_RECEIPT_TARGET_LABEL_CHARS) {
    return `${clean.slice(0, MAX_RECEIPT_TARGET_LABEL_CHARS - 1).trimEnd()}…`;
  }
  return clean;
}

function formatTargetLabelForSurface(
  surface: CuaSurface,
  targetId: string,
  preferredLabel?: string | undefined,
  gates?: ReadonlyArray<CuaEgressGate>,
): string {
  if (preferredLabel !== undefined && preferredLabel.trim().length > 0) {
    return sanitizeTurnTargetLabel(preferredLabel, surface, gates);
  }
  switch (surface) {
    case "desktop":
      return "Desktop";
    case "chrome": {
      const tabMatch = /^(?:tab[:-]?)?(\d+)$/iu.exec(targetId.trim());
      if (tabMatch !== null) {
        return `Chrome tab ${tabMatch[1]}`;
      }
      return "Chrome";
    }
    case "browser": {
      const trimmed = targetId.trim();
      if (trimmed.length === 0 || trimmed === "default") {
        return "Preview browser";
      }
      const tabMatch = /^tab[:-]?([A-Za-z0-9_-]+)$/iu.exec(trimmed);
      if (tabMatch !== null) {
        return sanitizeTurnTargetLabel(`Browser tab ${tabMatch[1]}`, surface, gates);
      }
      return sanitizeTurnTargetLabel(`Browser ${trimmed}`, surface, gates);
    }
    case "mobile": {
      const trimmed = targetId.trim();
      if (trimmed.length === 0 || trimmed === "default") {
        return "Mobile device";
      }
      return sanitizeTurnTargetLabel(`Mobile device (${trimmed})`, surface, gates);
    }
  }
}

export function formatCuaTurnReceipt(summary: Omit<CuaTurnActivitySummary, "receipt">): string {
  const activeTargets = summary.targets.filter((target) => target.viewed || target.controlled);
  if (activeTargets.length === 0) {
    return "";
  }

  const anyViewed = activeTargets.some((target) => target.viewed);
  const anyControlled = activeTargets.some((target) => target.controlled);
  const verb =
    anyViewed && anyControlled ? "viewed and controlled" : anyViewed ? "viewed" : "controlled";

  const labels: string[] = [];
  const seenLabels = new Set<string>();
  for (const target of activeTargets) {
    const label = sanitizeTurnTargetLabel(target.label, target.surface);
    if (!seenLabels.has(label)) {
      seenLabels.add(label);
      labels.push(label);
    }
  }

  const targetList =
    labels.length <= MAX_RECEIPT_TARGETS_LISTED
      ? labels.join(", ")
      : `${labels.slice(0, MAX_RECEIPT_TARGETS_LISTED - 1).join(", ")} and ${labels.length - (MAX_RECEIPT_TARGETS_LISTED - 1)} more`;

  const countParts: string[] = [];
  if (summary.totalObservations > 0) {
    countParts.push(
      `${summary.totalObservations} ${summary.totalObservations === 1 ? "observation" : "observations"}`,
    );
  }
  if (summary.totalActions > 0) {
    countParts.push(`${summary.totalActions} ${summary.totalActions === 1 ? "action" : "actions"}`);
  }

  const pauseParts: string[] = [];
  if (summary.humanTakeovers > 0) {
    pauseParts.push(
      summary.humanTakeovers === 1
        ? "paused for human takeover"
        : `paused for human takeover (${summary.humanTakeovers} times)`,
    );
  }
  if (summary.sensitivePauses > 0) {
    pauseParts.push(
      summary.sensitivePauses === 1
        ? "paused for sensitive input"
        : `paused for sensitive input (${summary.sensitivePauses} times)`,
    );
  }

  const detailSections: string[] = [];
  if (countParts.length > 0) {
    detailSections.push(countParts.join(", "));
  }
  if (pauseParts.length > 0) {
    detailSections.push(pauseParts.join(", "));
  }

  if (detailSections.length === 0) {
    return `KMCode ${verb} ${targetList}`;
  }
  return `KMCode ${verb} ${targetList} (${detailSections.join("; ")})`;
}

const OBSERVATION_SECTION_KEYS: ReadonlyArray<OutputSectionName> = [
  "accessibilityTree",
  "visibleText",
  "consoleEntries",
  "networkEntries",
  "actionTimeline",
];

function redactWithGates(text: string, gates: ReadonlyArray<CuaEgressGate>): string {
  let out = sanitizeSurrogates(text);
  for (const gate of gates) {
    out = gate.redactText(out);
  }
  return out;
}

function boundUtf8Text(text: string, maxBytes: number): string {
  const safe = sanitizeSurrogates(text);
  if (utf8ByteLength(safe) <= maxBytes) return safe;
  const suffix = "… [truncated]";
  const suffixBytes = utf8ByteLength(suffix);
  const budget = Math.max(0, maxBytes - suffixBytes);
  if (budget <= 0) return "";
  let out = "";
  let used = 0;
  for (const ch of safe) {
    const chBytes = utf8ByteLength(ch);
    if (used + chBytes > budget) break;
    out += ch;
    used += chBytes;
  }
  return out + suffix;
}

function applyHygieneToString(
  text: string,
  gates: ReadonlyArray<CuaEgressGate>,
  maxBytes = MAX_CUA_STRING_BYTES,
): string {
  return boundUtf8Text(redactWithGates(text, gates), maxBytes);
}

function sanitizeJsonValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeJsonValue);
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) {
        out[key] = sanitizeJsonValue(entry);
      }
    }
    return out;
  }
  return value;
}

function sanitizeHygieneValue(
  value: unknown,
  gates: ReadonlyArray<CuaEgressGate>,
  keyHint?: string,
): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "string") {
    if (keyHint === "imageBase64") {
      return value;
    }
    const maxBytes =
      keyHint === "url" || keyHint === "title" ? MAX_CUA_URL_TITLE_BYTES : MAX_CUA_STRING_BYTES;
    return applyHygieneToString(value, gates, maxBytes);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeHygieneValue(item, gates));
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const sectionInput: Record<string, string> = {};
    let hasStringSection = false;
    for (const sectionKey of OBSERVATION_SECTION_KEYS) {
      const candidate = record[sectionKey];
      if (typeof candidate === "string" && candidate.length > 0) {
        sectionInput[sectionKey] = redactWithGates(candidate, gates);
        hasStringSection = true;
      }
    }

    const shed = hasStringSection
      ? shedOutputToBudget(sectionInput as OutputSectionsInput, MAX_CUA_OBSERVATION_BYTES)
      : undefined;

    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      if (entry === undefined) continue;
      if (shed !== undefined && key in sectionInput) {
        const surviving = shed.sections[key as OutputSectionName];
        if (surviving !== undefined) {
          out[key] = surviving;
        }
        continue;
      }
      if (key === "treeMarkdown" && typeof entry === "string") {
        const redactedTree = redactWithGates(entry, gates);
        const treeShed = shedOutputToBudget(
          { accessibilityTree: redactedTree },
          MAX_CUA_OBSERVATION_BYTES,
        );
        out[key] =
          treeShed.sections.accessibilityTree ??
          boundUtf8Text(redactedTree, MAX_CUA_OBSERVATION_BYTES);
        continue;
      }
      out[key] = sanitizeHygieneValue(entry, gates, key);
    }

    if (
      shed !== undefined &&
      (shed.omittedSections.length > 0 || shed.truncatedSections.length > 0)
    ) {
      out.outputHygiene = {
        totalBytes: shed.totalBytes,
        maxBytes: shed.maxBytes,
        originalBytes: shed.originalBytes,
        omittedSections: shed.omittedSections,
        truncatedSections: shed.truncatedSections,
      };
    }

    return out;
  }
  return value;
}

function sanitizeAxDiff(
  axDiff: CuaAxDiffSummary | undefined,
  gates: ReadonlyArray<CuaEgressGate>,
): CuaAxDiffSummary | undefined {
  if (axDiff === undefined) return undefined;
  return {
    ...axDiff,
    text: applyHygieneToString(axDiff.text, gates, MAX_CUA_OBSERVATION_BYTES),
  };
}

function formatHygieneReceipt(
  outcome: CuaActionOutcome,
  meta: ActionReceiptMeta,
  gates: ReadonlyArray<CuaEgressGate>,
): string {
  return applyHygieneToString(formatActionReceipt(outcome, meta), gates, MAX_CUA_RECEIPT_BYTES);
}

function isModuleNotInstalledError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const code = (error as { readonly code?: unknown }).code;
    if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return /cannot find (?:package|module)|failed to resolve|not installed|module not found/iu.test(
    message,
  );
}

function parseWindowId(raw: string | bigint | undefined): bigint | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "bigint") return raw;
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) return undefined;
  return BigInt(trimmed);
}

function isSensitiveRefusalOutcome(outcome: CuaActionOutcome | undefined): boolean {
  return (
    outcome !== undefined &&
    outcome.status === "refused" &&
    (outcome.refusalCode === "egress_blocked_sensitive" ||
      outcome.refusalCode === "egress_blocked_secret_taint")
  );
}

function normalizeMobileRef(ref: string | undefined): string | undefined {
  if (ref === undefined) return undefined;
  return ref.startsWith("@") ? ref : `@${ref}`;
}

function mapMobileRefusalReason(reason: string | undefined): CuaRefusalCode {
  switch (reason) {
    case "sensitive_egress_locked":
      return "egress_blocked_sensitive";
    case "control_generation_mismatch":
      return "stale_control_generation";
    case "stale_observation_revision":
    case "stale_ref":
      return "stale_observation_revision";
    case "cancelled":
      return "cancelled";
    case "invalid_arguments":
    case "unsupported_key":
      return "invalid_argument";
    default:
      return "native_refused";
  }
}

function mapMobileResultToOutcome(
  result: MobileActionResult,
): CuaActionOutcome<MobileActionResult> {
  switch (result.outcome) {
    case "delivered":
      return deliveredOutcome({
        data: result,
        nativeStatus: "delivered",
        ...(result.message !== undefined ? { message: result.message } : {}),
      });
    case "partial":
      return partialOutcome(result.message ?? "Mobile action partially completed", {
        data: result,
        nativeStatus: "partial",
      });
    case "refused":
      return refusedOutcome(
        mapMobileRefusalReason(result.refusalReason),
        result.message ?? `Mobile action refused (${result.refusalReason ?? "native_refused"})`,
        {
          nativeStatus: "refused",
          ...(result.refusalReason !== undefined ? { nativeCode: result.refusalReason } : {}),
        },
      );
    case "unknown":
      return unknownOutcome("unverifiable", result.message ?? "Mobile action outcome unknown", {
        nativeStatus: "unknown",
      });
  }
}

function mapPreviewErrorToOutcome(error: PreviewAutomationError): CuaActionOutcome {
  if (
    error._tag === "PreviewAutomationExecutionError" &&
    "remoteTag" in error &&
    error.remoteTag === "BrowserSensitiveLockError"
  ) {
    return refusedOutcome(
      "egress_blocked_sensitive",
      error.message || "Browser egress suppressed while sensitive lock is active",
      { nativeStatus: "BrowserSensitiveLockError" },
    );
  }
  switch (error._tag) {
    case "PreviewAutomationControlInterruptedError":
      return unknownOutcome("takeover_in_flight", error.message, {
        nativeStatus: error._tag,
      });
    case "PreviewAutomationInvalidSelectorError":
      return refusedOutcome(
        "staleRef" in error && error.staleRef === true
          ? "stale_observation_revision"
          : "target_not_found",
        error.message,
        { nativeStatus: error._tag },
      );
    case "PreviewAutomationTabNotFoundError":
    case "PreviewAutomationNoAvailableHostError":
      return refusedOutcome("target_not_found", error.message, { nativeStatus: error._tag });
    case "PreviewAutomationTimeoutError":
      return unknownOutcome("unverifiable", error.message, { nativeStatus: error._tag });
    case "PreviewAutomationUnavailableError":
    case "PreviewAutomationRemoteUnavailableError":
      return refusedOutcome("permission_denied", error.message, { nativeStatus: error._tag });
    default:
      return refusedOutcome("native_refused", error.message, { nativeStatus: error._tag });
  }
}

function extractBrowserSnapshotElements(
  snapshot: PreviewAutomationSnapshot | PreviewAutomationSnapshotMetadata,
): {
  readonly elements: ReadonlyArray<CuaBatchObservedElement>;
  readonly axNodes: ReadonlyArray<AxNode>;
} {
  const elements: CuaBatchObservedElement[] = [];
  const axNodes: AxNode[] = [];
  const tree = typeof snapshot.accessibilityTree === "string" ? snapshot.accessibilityTree : "";
  const refPattern = /-\s+([a-zA-Z0-9_-]+)(?:\s+"([^"]*)")?[^\n]*\[ref=([a-zA-Z0-9_-]+)\]/gu;
  let index = 0;
  for (const match of tree.matchAll(refPattern)) {
    const role = match[1] ?? "generic";
    const name = match[2] ?? "";
    const ref = match[3]!;
    elements.push({ ref, role, ...(name.length > 0 ? { name } : {}) });
    axNodes.push({
      id: ref,
      parentId: null,
      siblingIndex: index,
      role,
      name,
    });
    index += 1;
  }
  return { elements, axNodes };
}

function desktopWindowToAxSnapshot(obs: DesktopWindowObservation): AxTreeSnapshot {
  const nodes: AxNode[] = obs.elements.map((el, index) => ({
    id: el.opaqueRef,
    parentId: null,
    siblingIndex: index,
    role: el.fingerprint.role,
    name: el.fingerprint.name ?? "",
    ...(el.fingerprint.enabled === false ? { states: ["disabled"] } : {}),
    ...(el.frame !== undefined ? { bounds: el.frame } : {}),
  }));
  return {
    targetId: obs.targetRef.targetId,
    rootId: obs.rootId,
    revision: obs.targetRef.observationRevision,
    isFrontmost: obs.isFrontmost ?? true,
    nodes,
  };
}

function toAxDiffSummary(result: AxTreeObservationResult): CuaAxDiffSummary {
  if (result.mode === "diff") {
    return {
      mode: "diff",
      revision: result.snapshot.revision,
      baseRevision: result.delta.baseRevision,
      text: result.text,
    };
  }
  return {
    mode: "full",
    revision: result.snapshot.revision,
    fallbackReason: result.fallbackReason,
    text: result.text,
  };
}

function checkStepBlockedUrl(step: CuaBatchStep): string | undefined {
  if (step.expect?.urlIncludes !== undefined && isBlockedApprovalUrl(step.expect.urlIncludes)) {
    return step.expect.urlIncludes;
  }
  return undefined;
}

function validateStepRefSyntax(step: CuaBatchStep): string | undefined {
  if ("ref" in step && typeof step.ref === "string") {
    const stripped = extractStrippedRef(step.ref);
    if (stripped !== undefined) {
      return formatSelfTeachingError({
        code: "invalid_argument",
        message: `Invalid ref "${step.ref}" on ${step.kind} step.`,
        refArg: step.ref,
        topic: "refs",
      });
    }
  }
  return undefined;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractAxSnapshotFromUnknown(
  targetId: string,
  rootId: string,
  revision: number,
  data: unknown,
): AxTreeSnapshot | undefined {
  if (!isObjectRecord(data)) return undefined;
  if (Array.isArray(data.axNodes)) {
    return {
      targetId,
      rootId: typeof data.rootId === "string" ? data.rootId : rootId,
      revision: typeof data.revision === "number" ? data.revision : revision,
      isFrontmost: typeof data.isFrontmost === "boolean" ? data.isFrontmost : true,
      nodes: data.axNodes as ReadonlyArray<AxNode>,
    };
  }
  if (Array.isArray(data.elements)) {
    const nodes: AxNode[] = [];
    let idx = 0;
    for (const raw of data.elements) {
      if (!isObjectRecord(raw)) continue;
      const id =
        typeof raw.opaqueRef === "string"
          ? raw.opaqueRef
          : typeof raw.ref === "string"
            ? raw.ref
            : undefined;
      if (id === undefined) continue;
      const fp = isObjectRecord(raw.fingerprint) ? raw.fingerprint : undefined;
      const role =
        typeof raw.role === "string"
          ? raw.role
          : typeof fp?.role === "string"
            ? fp.role
            : "generic";
      const name =
        typeof raw.name === "string" ? raw.name : typeof fp?.name === "string" ? fp.name : "";
      nodes.push({ id, parentId: null, siblingIndex: idx, role, name });
      idx += 1;
    }
    return {
      targetId,
      rootId: typeof data.rootId === "string" ? data.rootId : rootId,
      revision,
      isFrontmost: typeof data.isFrontmost === "boolean" ? data.isFrontmost : true,
      nodes,
    };
  }
  return undefined;
}

export const makeCuaService = Effect.fn("CuaService.make")(function* (
  options?: MakeCuaServiceOptions,
) {
  const defaultHostId = options?.hostId ?? "local";
  const defaultOsSessionId = options?.osSessionId ?? "default";
  const desktopEgressGate = options?.egressGate ?? new CuaEgressGate();
  const arbiter = new SessionInputArbiter();
  const axDiffStore = new AxTreeDiffStore({
    maxSnapshotsPerTarget: options?.maxAxSnapshotsPerTarget ?? 16,
  });
  const catalog = new CuaToolCatalog({ toolGroups: true });
  const chromeRelays = new Map<string, FilteredChromeRelay>();
  const ownedChromeServers = new Map<string, OwnedChromeRelayEntry>();
  const targetEgressGates = new Map<string, CuaEgressGate>();
  const browserStates = new Map<string, TrackedBrowserState>();
  const desktopWindows = new Map<string, TrackedDesktopWindow>();
  const desktopWindowLabels = new Map<string, string>();
  const threadSessions = new Map<string, Set<string>>();
  const threadBySession = new Map<string, string>();
  const lastSessionByTargetKey = new Map<string, string>();
  const turnActivityBySession = new Map<string, MutableSessionTurnLedger>();
  const sessionTurnEpochs = new Map<string, number>();
  const lastTurnReceipts = new Map<string, CuaTurnActivitySummary>();

  const cacheDesktopWindowLabel = (targetId: string, appName: string | undefined): void => {
    if (appName === undefined) return;
    const trimmed = appName.trim();
    if (trimmed.length === 0) return;
    desktopWindowLabels.delete(targetId);
    desktopWindowLabels.set(targetId, trimmed);
    while (desktopWindowLabels.size > MAX_DESKTOP_WINDOW_LABELS) {
      const oldestKey = desktopWindowLabels.keys().next().value;
      if (oldestKey === undefined) break;
      desktopWindowLabels.delete(oldestKey);
    }
  };

  const getTurnEpoch = (sessionId: string): number => sessionTurnEpochs.get(sessionId) ?? 0;

  const getOrCreateTurnLedger = (sessionId: string): MutableSessionTurnLedger | undefined => {
    if (sessionId.trim().length === 0) return undefined;
    let ledger = turnActivityBySession.get(sessionId);
    if (ledger === undefined) {
      ledger = {
        targets: new Map(),
        humanTakeovers: 0,
        sensitivePauses: 0,
        touchedDesktop: false,
      };
      turnActivityBySession.set(sessionId, ledger);
    }
    return ledger;
  };

  const markSessionTouchedDesktop = (sessionId: string, expectedEpoch?: number): void => {
    if (expectedEpoch !== undefined && getTurnEpoch(sessionId) !== expectedEpoch) return;
    const ledger = getOrCreateTurnLedger(sessionId);
    if (ledger !== undefined) {
      ledger.touchedDesktop = true;
    }
  };

  const recordTargetTurnActivity = (input: {
    readonly sessionId: string;
    readonly surface: CuaSurface;
    readonly targetId: string;
    readonly preferredLabel?: string | undefined;
    readonly observations?: number | undefined;
    readonly actions?: number | undefined;
    readonly targetKey?: string | undefined;
    readonly expectedEpoch?: number | undefined;
    readonly gates?: ReadonlyArray<CuaEgressGate> | undefined;
  }): void => {
    if (
      input.expectedEpoch !== undefined &&
      getTurnEpoch(input.sessionId) !== input.expectedEpoch
    ) {
      return;
    }
    const observations = input.observations ?? 0;
    const actions = input.actions ?? 0;
    if (observations <= 0 && actions <= 0) return;
    const ledger = getOrCreateTurnLedger(input.sessionId);
    if (ledger === undefined) return;
    if (input.surface === "desktop") {
      ledger.touchedDesktop = true;
    }
    if (input.targetKey !== undefined) {
      lastSessionByTargetKey.set(input.targetKey, input.sessionId);
    }
    const entryKey = `${input.surface}:${input.targetId}`;
    const resolvedLabel = formatTargetLabelForSurface(
      input.surface,
      input.targetId,
      input.preferredLabel,
      input.gates,
    );
    const existing = ledger.targets.get(entryKey);
    if (existing !== undefined) {
      if (observations > 0) {
        existing.viewed = true;
        existing.observations += observations;
      }
      if (actions > 0) {
        existing.controlled = true;
        existing.actions += actions;
      }
      if (
        isGenericSurfaceLabel(existing.label, input.surface) &&
        !isGenericSurfaceLabel(resolvedLabel, input.surface)
      ) {
        existing.label = resolvedLabel;
      }
      return;
    }
    ledger.targets.set(entryKey, {
      surface: input.surface,
      targetId: input.targetId,
      label: resolvedLabel,
      viewed: observations > 0,
      controlled: actions > 0,
      observations,
      actions,
    });
  };

  const recordSessionHumanTakeover = (
    sessionId: string,
    options?: {
      readonly sensitive?: boolean | undefined;
      readonly expectedEpoch?: number | undefined;
    },
  ): void => {
    if (options?.expectedEpoch !== undefined && getTurnEpoch(sessionId) !== options.expectedEpoch) {
      return;
    }
    const ledger = getOrCreateTurnLedger(sessionId);
    if (ledger === undefined) return;
    ledger.humanTakeovers += 1;
    if (options?.sensitive === true) {
      ledger.sensitivePauses += 1;
    }
  };

  const recordSessionSensitivePause = (
    sessionId: string,
    count = 1,
    expectedEpoch?: number,
  ): void => {
    if (count <= 0) return;
    if (expectedEpoch !== undefined && getTurnEpoch(sessionId) !== expectedEpoch) return;
    const ledger = getOrCreateTurnLedger(sessionId);
    if (ledger === undefined) return;
    ledger.sensitivePauses += count;
  };

  const storeLastTurnReceipt = (sessionId: string, summary: CuaTurnActivitySummary): void => {
    lastTurnReceipts.delete(sessionId);
    lastTurnReceipts.set(sessionId, summary);
    while (lastTurnReceipts.size > MAX_LAST_TURN_RECEIPTS) {
      const oldestKey = lastTurnReceipts.keys().next().value;
      if (oldestKey === undefined) break;
      lastTurnReceipts.delete(oldestKey);
    }
  };

  const getStoredLastTurnReceipt = (sessionId: string): CuaTurnActivitySummary | undefined => {
    const existing = lastTurnReceipts.get(sessionId);
    if (existing === undefined) return undefined;
    lastTurnReceipts.delete(sessionId);
    lastTurnReceipts.set(sessionId, existing);
    return existing;
  };

  const consumeSessionTurnActivity = (
    sessionId: string,
  ): {
    readonly summary: CuaTurnActivitySummary | undefined;
    readonly touchedDesktop: boolean;
  } => {
    sessionTurnEpochs.set(sessionId, getTurnEpoch(sessionId) + 1);
    const ledger = turnActivityBySession.get(sessionId);
    turnActivityBySession.delete(sessionId);
    if (ledger === undefined) {
      return { summary: undefined, touchedDesktop: false };
    }
    const targets: CuaTurnTargetActivity[] = [];
    let totalObservations = 0;
    let totalActions = 0;
    for (const target of ledger.targets.values()) {
      if (!target.viewed && !target.controlled) continue;
      targets.push({
        surface: target.surface,
        targetId: target.targetId,
        label: target.label,
        viewed: target.viewed,
        controlled: target.controlled,
        observations: target.observations,
        actions: target.actions,
      });
      totalObservations += target.observations;
      totalActions += target.actions;
    }
    if (targets.length === 0) {
      return { summary: undefined, touchedDesktop: ledger.touchedDesktop };
    }
    const baseSummary: Omit<CuaTurnActivitySummary, "receipt"> = {
      sessionId,
      targets,
      totalObservations,
      totalActions,
      humanTakeovers: ledger.humanTakeovers,
      sensitivePauses: ledger.sensitivePauses,
    };
    const receipt = formatCuaTurnReceipt(baseSummary);
    if (receipt.length === 0) {
      return { summary: undefined, touchedDesktop: ledger.touchedDesktop };
    }
    return {
      summary: {
        ...baseSummary,
        receipt,
      },
      touchedDesktop: ledger.touchedDesktop,
    };
  };

  const pruneLastSessionTargets = (sessionId: string): void => {
    for (const [targetKey, ownerSessionId] of lastSessionByTargetKey.entries()) {
      if (ownerSessionId === sessionId) {
        lastSessionByTargetKey.delete(targetKey);
      }
    }
  };

  const previewBrokerOpt =
    options?.previewBroker !== undefined
      ? Option.some(options.previewBroker)
      : yield* Effect.serviceOption(PreviewAutomationBroker.PreviewAutomationBroker);
  const serverBrowserOpt =
    options?.serverBrowser !== undefined
      ? Option.some(options.serverBrowser)
      : yield* Effect.serviceOption(ServerBrowser.ServerBrowser);
  const deviceServiceOpt =
    options?.deviceService !== undefined
      ? Option.some(options.deviceService)
      : yield* Effect.serviceOption(DeviceService.DeviceService);
  const secretRequestsOpt =
    options?.secretRequests !== undefined
      ? Option.some(options.secretRequests)
      : yield* Effect.serviceOption(SecretRequests.SecretRequests);
  const threadManagementOpt =
    options?.threadManagement !== undefined
      ? Option.some(options.threadManagement)
      : yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
  const serverSettingsOpt =
    options?.serverSettings !== undefined
      ? Option.some(options.serverSettings)
      : yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const previewAgentActivityOpt =
    options?.previewAgentActivity !== undefined
      ? Option.some(options.previewAgentActivity)
      : yield* Effect.serviceOption(PreviewAgentActivity.PreviewAgentActivity);
  const scopeOpt = yield* Effect.serviceOption(Scope.Scope);

  const trackThreadSession = (input: {
    readonly sessionId: string;
    readonly scope?: McpInvocationContext.McpThreadInvocationScope | undefined;
    readonly observerId?: string | undefined;
  }): void => {
    const candidateThreadIds = new Set<string>();
    if (input.scope?.thread.threadId !== undefined) {
      candidateThreadIds.add(input.scope.thread.threadId);
      threadBySession.set(input.sessionId, input.scope.thread.threadId);
    }
    if (input.observerId !== undefined && input.observerId.length > 0) {
      candidateThreadIds.add(input.observerId);
    }
    if (candidateThreadIds.size === 0 && input.sessionId.length > 0) {
      candidateThreadIds.add(input.sessionId);
    }
    for (const threadId of candidateThreadIds) {
      let sessions = threadSessions.get(threadId);
      if (sessions === undefined) {
        sessions = new Set<string>();
        threadSessions.set(threadId, sessions);
      }
      sessions.add(input.sessionId);
    }
  };

  const pruneSessionFromThreadTracking = (sessionId: string): void => {
    for (const [threadId, sessions] of threadSessions.entries()) {
      sessions.delete(sessionId);
      if (sessions.size === 0) {
        threadSessions.delete(threadId);
      }
    }
  };

  const stopOwnedChromeServersForSession = async (sessionId: string): Promise<void> => {
    const toStop: OwnedChromeRelayEntry[] = [];
    for (const [key, entry] of ownedChromeServers.entries()) {
      if (entry.sessionId === sessionId || entry.sessionKey === sessionId) {
        ownedChromeServers.delete(key);
        chromeRelays.delete(key);
        targetEgressGates.delete(entry.targetKey);
        toStop.push(entry);
      }
    }
    await Promise.allSettled(toStop.map((entry) => entry.server.stop()));
  };

  const stopAllOwnedChromeServers = async (): Promise<void> => {
    const toStop = [...ownedChromeServers.values()];
    ownedChromeServers.clear();
    for (const entry of toStop) {
      chromeRelays.delete(entry.sessionKey);
      targetEgressGates.delete(entry.targetKey);
    }
    await Promise.allSettled(toStop.map((entry) => entry.server.stop()));
  };

  const collectEgressGates = (primary?: CuaEgressGate): ReadonlyArray<CuaEgressGate> => {
    const gates = new Set<CuaEgressGate>();
    if (primary !== undefined) gates.add(primary);
    gates.add(desktopEgressGate);
    if (desktopLoadState.kind === "ready") {
      gates.add(desktopLoadState.adapter.egressGate);
    }
    for (const gate of targetEgressGates.values()) gates.add(gate);
    for (const relay of chromeRelays.values()) gates.add(relay.egressGate);
    return [...gates];
  };

  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const hostEnv = yield* HostProcess.Environment;

  const resolveInitialDesktopState = (): DesktopLoadState => {
    if (options?.desktopBridgeClient !== undefined) {
      return { kind: "ready", adapter: options.desktopBridgeClient };
    }
    if (options?.desktopAdapter !== undefined) {
      return { kind: "ready", adapter: options.desktopAdapter };
    }
    const explicitBridge =
      options?.desktopBridgeUrl !== undefined && options?.desktopBridgeToken !== undefined
        ? { url: options.desktopBridgeUrl.trim(), token: options.desktopBridgeToken.trim() }
        : undefined;
    const bridgeConfig =
      explicitBridge !== undefined &&
      explicitBridge.url.length > 0 &&
      explicitBridge.token.length > 0
        ? explicitBridge
        : options?.loadDesktopAdapter === undefined
          ? resolveDesktopCuaBridgeConfigFromEnv(hostEnv)
          : undefined;
    if (bridgeConfig !== undefined) {
      try {
        return {
          kind: "ready",
          adapter: createDesktopCuaBridgeClient({
            url: bridgeConfig.url,
            token: bridgeConfig.token,
            ...(options?.hostId !== undefined ? { hostId: options.hostId } : {}),
            egressGate: desktopEgressGate,
          }),
        };
      } catch (error: unknown) {
        return {
          kind: "error",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return { kind: "unloaded" };
  };

  let desktopLoadState: DesktopLoadState = resolveInitialDesktopState();

  const loadDesktopAdapterAsync = async (): Promise<DesktopLoadedState> => {
    if (desktopLoadState.kind !== "unloaded") {
      return desktopLoadState;
    }
    try {
      const adapter =
        options?.loadDesktopAdapter !== undefined
          ? await options.loadDesktopAdapter()
          : await NativeDesktopAdapter.fromPackage({
              hostId: defaultHostId,
              egressGate: desktopEgressGate,
            });
      const ready: DesktopLoadedState = { kind: "ready", adapter };
      desktopLoadState = ready;
      return ready;
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      const failed: DesktopLoadedState = isModuleNotInstalledError(error)
        ? {
            kind: "not_installed",
            detail: `Native desktop driver (@trycua/cua-driver) is not installed: ${detail}`,
          }
        : {
            kind: "error",
            detail: `Native desktop driver failed to initialize: ${detail}`,
          };
      desktopLoadState = failed;
      return failed;
    }
  };

  const probeDesktopStatusAsync = async (
    signal?: AbortSignal,
  ): Promise<CuaDesktopSurfaceStatus> => {
    const loaded = await loadDesktopAdapterAsync();
    if (loaded.kind === "not_installed") {
      return {
        status: "not_installed",
        available: false,
        hostId: defaultHostId,
        detail: loaded.detail,
      };
    }
    if (loaded.kind === "error") {
      return {
        status: "error",
        available: false,
        hostId: defaultHostId,
        detail: loaded.detail,
      };
    }
    if (loaded.adapter.preflightStatus !== undefined) {
      return loaded.adapter.preflightStatus(signal);
    }
    try {
      const permissions = await loaded.adapter.checkPermissions(signal);
      if (permissions.accessibility === false || permissions.screenRecording === false) {
        return {
          status: "permission_required",
          available: false,
          hostId: loaded.adapter.hostId,
          permissions,
          detail:
            "OS Accessibility and Screen Recording permissions are required for native desktop control.",
        };
      }
      return {
        status: "ready",
        available: true,
        hostId: loaded.adapter.hostId,
        permissions,
      };
    } catch (error: unknown) {
      return {
        status: "error",
        available: false,
        hostId: loaded.adapter.hostId,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const getGateForTarget = (surface: CuaSurface, targetKey: string): CuaEgressGate => {
    if (surface === "desktop") {
      if (desktopLoadState.kind === "ready") {
        return desktopLoadState.adapter.egressGate;
      }
      return desktopEgressGate;
    }
    let gate = targetEgressGates.get(targetKey);
    if (gate === undefined) {
      gate = new CuaEgressGate();
      targetEgressGates.set(targetKey, gate);
    }
    return gate;
  };

  const aggregateEgressState = (): EgressStateSnapshot => {
    const reasons = new Set<string>(desktopEgressGate.getState().sensitiveReasons);
    let secretTainted = desktopEgressGate.isSecretTainted();
    let taintedOrigin = desktopEgressGate.getState().taintedOrigin;
    if (desktopLoadState.kind === "ready") {
      const st = desktopLoadState.adapter.egressGate.getState();
      for (const r of st.sensitiveReasons) reasons.add(r);
      if (st.secretTainted) secretTainted = true;
      taintedOrigin ??= st.taintedOrigin;
    }
    for (const gate of targetEgressGates.values()) {
      const st = gate.getState();
      for (const r of st.sensitiveReasons) reasons.add(r);
      if (st.secretTainted) secretTainted = true;
      taintedOrigin ??= st.taintedOrigin;
    }
    for (const relay of chromeRelays.values()) {
      const st = relay.egressGate.getState();
      for (const r of st.sensitiveReasons) reasons.add(r);
      if (st.secretTainted) secretTainted = true;
      taintedOrigin ??= st.taintedOrigin;
    }
    return {
      sensitiveReasons: [...reasons],
      secretTainted,
      ...(taintedOrigin !== undefined ? { taintedOrigin } : {}),
      recordingSuppressed: reasons.size > 0,
    };
  };

  const resolveProjectIdAsync = async (
    explicitProjectId: ProjectId | undefined,
    scope: McpInvocationContext.McpThreadInvocationScope | undefined,
  ): Promise<ProjectId | undefined> => {
    if (explicitProjectId !== undefined) return explicitProjectId;
    if (scope === undefined || Option.isNone(threadManagementOpt)) return undefined;
    return runPromise(
      threadManagementOpt.value.getThreadShell(scope.thread.threadId).pipe(
        Effect.map((shell) => shell?.projectId),
        Effect.orElseSucceed(() => undefined),
      ),
    );
  };

  const consumeSecretAsync = async (
    secretRefRaw: string,
    projectId: ProjectId | undefined,
    scope: McpInvocationContext.McpThreadInvocationScope | undefined,
    gate: CuaEgressGate,
    origin?: string,
  ): Promise<CuaActionOutcome<string>> => {
    if (Option.isNone(secretRequestsOpt)) {
      return refusedOutcome("permission_denied", "SecretRequests service is unavailable");
    }
    const resolvedProjectId = await resolveProjectIdAsync(projectId, scope);
    if (resolvedProjectId === undefined) {
      return refusedOutcome(
        "permission_denied",
        "A secretRef can only be consumed within a project-scoped thread",
      );
    }
    const result = await runPromise(
      secretRequestsOpt.value
        .consume({ ref: SecretRef.make(secretRefRaw), projectId: resolvedProjectId })
        .pipe(
          Effect.map((value) => ({ ok: true as const, value })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, message: error.message })),
        ),
    );
    if (!result.ok) {
      return refusedOutcome("permission_denied", `Could not consume secretRef: ${result.message}`);
    }
    gate.markSecretTaint([result.value], origin);
    gate.enterSensitive("secret_fill");
    return deliveredOutcome({ data: result.value, nativeStatus: "secret_consumed" });
  };

  const resolveChromeRelay = (
    sessionId: string,
    targetId?: string,
  ): FilteredChromeRelay | undefined => {
    if (targetId !== undefined) {
      const byTarget = chromeRelays.get(targetId);
      if (byTarget !== undefined) return byTarget;
    }
    const bySession = chromeRelays.get(sessionId);
    if (bySession !== undefined) return bySession;
    return chromeRelays.values().next().value;
  };

  const status: CuaServiceShape["status"] = Effect.fn("CuaService.status")(function* (opts) {
    const desktop = yield* Effect.promise((signal) => probeDesktopStatusAsync(signal));

    let mobileAvailable = false;
    let mobileHostStatus: string | undefined;
    let mobileOpenSessionCount = 0;
    if (Option.isSome(deviceServiceOpt)) {
      const deviceState = yield* deviceServiceOpt.value.state.pipe(
        Effect.orElseSucceed(() => null),
      );
      if (deviceState !== null) {
        mobileHostStatus = deviceState.hostStatus;
        mobileOpenSessionCount = deviceState.sessions.length;
        mobileAvailable = deviceState.hostStatus !== "disabled";
      }
    }

    let attachedTabCount = 0;
    for (const relay of chromeRelays.values()) {
      attachedTabCount += relay.listAttachedTabs().length;
    }

    const egress = aggregateEgressState();
    const browserAvailable =
      options?.browserBridge !== undefined || Option.isSome(previewBrokerOpt);
    const chromeAvailable = chromeRelays.size > 0;
    const vaultAvailable = Option.isSome(secretRequestsOpt);

    const enabledSurfaces: Array<"browser" | "chrome" | "desktop" | "mobile" | "vault"> = [];
    if (browserAvailable) enabledSurfaces.push("browser");
    if (chromeAvailable) enabledSurfaces.push("chrome");
    if (desktop.available) enabledSurfaces.push("desktop");
    if (mobileAvailable) enabledSurfaces.push("mobile");
    if (vaultAvailable) enabledSurfaces.push("vault");

    const invocationOpt = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
    const callerSessionId =
      opts?.sessionId ??
      (Option.isSome(invocationOpt) && invocationOpt.value.thread !== undefined
        ? `${invocationOpt.value.thread.providerSessionId}:${invocationOpt.value.thread.threadId}`
        : undefined);
    const lastTurnReceipt =
      callerSessionId !== undefined ? getStoredLastTurnReceipt(callerSessionId) : undefined;

    return {
      surfaces: {
        browser: {
          available: browserAvailable,
          sensitiveLocked: egress.recordingSuppressed,
        },
        chrome: {
          available: chromeAvailable,
          relayCount: chromeRelays.size,
          attachedTabCount,
        },
        desktop,
        mobile: {
          available: mobileAvailable,
          ...(mobileHostStatus !== undefined ? { hostStatus: mobileHostStatus } : {}),
          openSessionCount: mobileOpenSessionCount,
        },
        vault: {
          available: vaultAvailable,
        },
      },
      egress,
      leases: arbiter.listTargets(),
      docTopics: catalog.listTopicDocs(),
      ...(opts?.includeFamilyMap === true
        ? {
            familyMap: catalog.buildFamilyMapInstructions({
              enabledSurfaces: enabledSurfaces.length > 0 ? enabledSurfaces : ["browser"],
            }),
          }
        : {}),
      ...(lastTurnReceipt !== undefined ? { lastTurnReceipt } : {}),
    };
  });

  const getDocs: CuaServiceShape["getDocs"] = Effect.fn("CuaService.getDocs")((topic) =>
    Effect.sync(() => {
      const requested = (topic ?? "index").trim().toLowerCase();
      const topicNames = catalog.listTopicDocs();
      const availableTopics = ["index", ...topicNames];
      if (requested === "" || requested === "index") {
        const content = catalog.buildFamilyMapInstructions({
          enabledSurfaces: ["browser", "chrome", "desktop", "mobile", "vault"],
        });
        return {
          ok: true,
          topic: "index",
          title: "KM-CUA Layer 0 Family Map",
          bytes: utf8ByteLength(content),
          content,
          availableTopics,
        };
      }
      const doc = catalog.getTopicDoc(requested);
      if (doc === undefined) {
        const message = formatSelfTeachingError({
          code: "invalid_argument",
          message: `Unknown CUA documentation topic "${requested}". Valid topics: ${availableTopics.join(", ")}.`,
        });
        return {
          ok: false,
          topic: requested,
          title: "Unknown topic",
          bytes: utf8ByteLength(message),
          content: message,
          availableTopics,
        };
      }
      return {
        ok: true,
        topic: doc.topic,
        title: doc.title,
        bytes: doc.bytes,
        content: doc.content,
        availableTopics,
      };
    }),
  );

  const buildBrowserExecutor = (
    input: CuaRunBatchInput,
    descriptor: ArbiterTargetDescriptor,
    targetKey: string,
    gate: CuaEgressGate,
    onAxSnapshot: (snapshot: AxTreeSnapshot) => void,
  ): CuaBatchExecutor => {
    let tracked = browserStates.get(targetKey);
    if (tracked === undefined) {
      tracked = {
        observationRevision: 0,
        rootId: `${targetKey}:root`,
        elements: new Map(),
        ...(typeof input.tabId === "string" ? { tabId: PreviewTabId.make(input.tabId) } : {}),
      };
      browserStates.set(targetKey, tracked);
    }

    if (options?.browserBridge !== undefined) {
      const bridge = options.browserBridge;
      return {
        egressGate: gate,
        getLiveState: async () => {
          const gen = arbiter.getTargetState(targetKey)?.controlGeneration ?? 1;
          if (bridge.getLiveState !== undefined) {
            const live = await bridge.getLiveState();
            return {
              ...live,
              surface: "browser",
              hostId: descriptor.hostId,
              targetId: descriptor.targetId,
              controlGeneration: gen,
            };
          }
          return {
            surface: "browser",
            hostId: descriptor.hostId,
            targetId: descriptor.targetId,
            controlGeneration: gen,
            observationRevision: tracked.observationRevision,
            rootId: tracked.rootId,
            ...(tracked.url !== undefined ? { url: tracked.url } : {}),
            elements: tracked.elements,
          };
        },
        executeStep: async (step, ctx) => {
          const blocked = checkStepBlockedUrl(step);
          if (blocked !== undefined) {
            return refusedOutcome(
              "blocked_origin",
              `Blocked Stripe Link approval origin on browser surface: ${blocked}`,
            );
          }
          const refErr = validateStepRefSyntax(step);
          if (refErr !== undefined) {
            return refusedOutcome("invalid_argument", refErr);
          }
          const outcome = await bridge.executeStep(step, ctx, {
            targetId: descriptor.targetId,
            egressGate: gate,
            consumeSecret: (ref) =>
              consumeSecretAsync(ref, input.projectId, input.scope, gate, tracked.url),
          });
          if (outcome.status === "delivered" && step.kind === "observe") {
            tracked.observationRevision += 1;
            const ax = extractAxSnapshotFromUnknown(
              descriptor.targetId,
              tracked.rootId,
              tracked.observationRevision,
              outcome.data,
            );
            if (ax !== undefined) onAxSnapshot(ax);
          }
          return outcome;
        },
        ...(bridge.observe !== undefined
          ? {
              observe: async (observeOptions, ctx) => {
                const outcome = await bridge.observe!(observeOptions, ctx, {
                  targetId: descriptor.targetId,
                  egressGate: gate,
                });
                if (outcome.status === "delivered") {
                  tracked.observationRevision += 1;
                  const ax = extractAxSnapshotFromUnknown(
                    descriptor.targetId,
                    tracked.rootId,
                    tracked.observationRevision,
                    outcome.data,
                  );
                  if (ax !== undefined) onAxSnapshot(ax);
                }
                return outcome;
              },
            }
          : {}),
      };
    }

    const invokeBroker = async <A = unknown>(
      operation: PreviewAutomationOperation,
      payload: unknown,
      timeoutMs?: number,
    ): Promise<CuaActionOutcome<A>> => {
      if (Option.isNone(previewBrokerOpt)) {
        return refusedOutcome("target_not_found", "PreviewAutomationBroker is unavailable");
      }
      if (input.scope === undefined) {
        return refusedOutcome(
          "permission_denied",
          "Browser batch requires a thread invocation scope",
        );
      }
      if (!input.scope.capabilities.has("preview")) {
        return refusedOutcome(
          "permission_denied",
          "Browser preview capability is not enabled for this thread",
        );
      }
      const tabId = tracked.tabId;
      const result = await runPromise(
        previewBrokerOpt.value
          .invoke<A>({
            scope: input.scope,
            operation,
            input: payload,
            ...(tabId !== undefined ? { tabId } : {}),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          })
          .pipe(
            Effect.map((data) => deliveredOutcome({ data, nativeStatus: operation })),
            Effect.catch((error) =>
              Effect.succeed(mapPreviewErrorToOutcome(error) as CuaActionOutcome<A>),
            ),
          ),
      );
      if (
        result.status === "delivered" &&
        isObjectRecord(result.data) &&
        typeof result.data.tabId === "string"
      ) {
        tracked.tabId = PreviewTabId.make(result.data.tabId);
      }
      return result;
    };

    const syncServerBrowserSensitiveLock = async (): Promise<void> => {
      if (
        Option.isNone(serverBrowserOpt) ||
        serverBrowserOpt.value.sensitiveLockState === undefined ||
        input.scope === undefined ||
        tracked.tabId === undefined
      ) {
        return;
      }
      const lockOpt = await runPromise(
        serverBrowserOpt.value
          .sensitiveLockState({ threadId: input.scope.thread.threadId, tabId: tracked.tabId })
          .pipe(Effect.orElseSucceed(() => Option.none())),
      );
      if (Option.isSome(lockOpt) && lockOpt.value.active) {
        gate.enterSensitive(lockOpt.value.primaryReason ?? "browser_sensitive_lock");
      }
    };

    const observeBrowser = async (
      observeOptions: CuaBatchFinalObserveOptions,
    ): Promise<CuaActionOutcome> => {
      await syncServerBrowserSensitiveLock();
      const egressCheck = gate.assertEgressAllowed("observe");
      if (!egressCheck.allowed) return egressCheck.outcome;
      if (observeOptions.includeScreenshot === true) {
        const shotCheck = gate.assertEgressAllowed("screenshot");
        if (!shotCheck.allowed) return shotCheck.outcome;
      }
      const snap = await invokeBroker<
        PreviewAutomationSnapshot | PreviewAutomationSnapshotMetadata
      >("snapshot", { pixelsRequired: observeOptions.includeScreenshot === true });
      if (snap.status !== "delivered" || snap.data === undefined) {
        return snap;
      }
      if (typeof snap.data.url === "string" && isBlockedApprovalUrl(snap.data.url)) {
        return refusedOutcome(
          "blocked_origin",
          `Browser tab points to blocked Stripe Link approval origin: ${snap.data.url}`,
        );
      }
      tracked.observationRevision += 1;
      tracked.url = snap.data.url;
      tracked.rootId = `${descriptor.targetId}:rev:${tracked.observationRevision}`;
      const { elements, axNodes } = extractBrowserSnapshotElements(snap.data);
      tracked.elements = new Map(elements.map((el) => [el.ref, el]));
      onAxSnapshot({
        targetId: descriptor.targetId,
        rootId: tracked.rootId,
        revision: tracked.observationRevision,
        isFrontmost: true,
        nodes: axNodes,
      });
      return deliveredOutcome({
        data: {
          url: snap.data.url,
          title: snap.data.title,
          rootId: tracked.rootId,
          observationRevision: tracked.observationRevision,
          elementCount: elements.length,
          ...(typeof snap.data.accessibilityTree === "string"
            ? { accessibilityTree: gate.redactText(snap.data.accessibilityTree) }
            : {}),
        },
        nativeStatus: "observed",
      });
    };

    return {
      egressGate: gate,
      getLiveState: async () => {
        await syncServerBrowserSensitiveLock();
        return {
          surface: "browser",
          hostId: descriptor.hostId,
          targetId: descriptor.targetId,
          controlGeneration: arbiter.getTargetState(targetKey)?.controlGeneration ?? 1,
          observationRevision: tracked.observationRevision,
          rootId: tracked.rootId,
          ...(tracked.url !== undefined ? { url: tracked.url } : {}),
          elements: tracked.elements,
        };
      },
      executeStep: async (step) => {
        const blocked = checkStepBlockedUrl(step);
        if (blocked !== undefined) {
          return refusedOutcome(
            "blocked_origin",
            `Blocked Stripe Link approval origin on browser surface: ${blocked}`,
          );
        }
        if (tracked.url !== undefined && isBlockedApprovalUrl(tracked.url)) {
          return refusedOutcome(
            "blocked_origin",
            `Refused browser action on blocked Stripe Link approval URL: ${tracked.url}`,
          );
        }
        const refErr = validateStepRefSyntax(step);
        if (refErr !== undefined) {
          return refusedOutcome("invalid_argument", refErr);
        }

        switch (step.kind) {
          case "click":
            return invokeBroker("click", {
              ...(step.ref !== undefined ? { locator: `aria-ref=${step.ref}` } : {}),
              ...(step.point !== undefined ? { x: step.point.x, y: step.point.y } : {}),
              ...(step.button !== undefined ? { button: step.button } : {}),
              ...(step.clickCount !== undefined ? { clickCount: step.clickCount } : {}),
            });
          case "type": {
            const typed = await invokeBroker("type", {
              ...(step.ref !== undefined ? { locator: `aria-ref=${step.ref}` } : {}),
              text: step.text,
              ...(step.clearFirst !== undefined ? { clear: step.clearFirst } : {}),
            });
            if (typed.status !== "delivered" || step.submit !== true) return typed;
            return invokeBroker("press", { key: "Enter" });
          }
          case "setValue":
            return invokeBroker("type", {
              locator: `aria-ref=${step.ref}`,
              text: step.value,
              clear: true,
            });
          case "press":
            return invokeBroker("press", {
              key: step.key,
              ...(step.modifiers !== undefined ? { modifiers: [...step.modifiers] } : {}),
            });
          case "scroll":
            return invokeBroker("scroll", {
              ...(step.ref !== undefined ? { locator: `aria-ref=${step.ref}` } : {}),
              deltaX: step.deltaX ?? 0,
              deltaY: step.deltaY ?? 0,
            });
          case "drag":
            if (step.fromRef === undefined || step.toRef === undefined) {
              return refusedOutcome("invalid_argument", "Browser drag requires fromRef and toRef");
            }
            return invokeBroker("drag", {
              source: `aria-ref=${step.fromRef}`,
              target: `aria-ref=${step.toRef}`,
            });
          case "select":
            return invokeBroker("select", {
              locator: `aria-ref=${step.ref}`,
              values: [...step.values],
            });
          case "wait":
            return invokeBroker(
              "waitFor",
              {
                ...(step.waitForText !== undefined ? { text: step.waitForText } : {}),
                ...(step.timeoutMs !== undefined ? { timeoutMs: step.timeoutMs } : {}),
              },
              step.timeoutMs,
            );
          case "observe":
            return observeBrowser({
              includeScreenshot: step.includeScreenshot,
              includeAccessibilityTree: step.includeAccessibilityTree,
            });
          case "fillSecretRef": {
            const consumed = await consumeSecretAsync(
              step.secretRef,
              input.projectId,
              input.scope,
              gate,
              tracked.url,
            );
            if (consumed.status !== "delivered" || consumed.data === undefined) {
              return consumed;
            }
            const slot = ServerBrowserPage.sealBlindSecret(consumed.data);
            try {
              const filled = await invokeBroker("type", {
                locator: `aria-ref=${step.ref}`,
                clear: true,
                [ServerBrowserPage.BLIND_SECRET_SLOT_KEY]: slot,
              });
              if (filled.status !== "delivered") return filled;
              if (
                Option.isSome(serverBrowserOpt) &&
                serverBrowserOpt.value.enterSensitiveInterval !== undefined &&
                input.scope !== undefined &&
                tracked.tabId !== undefined
              ) {
                await runPromise(
                  serverBrowserOpt.value
                    .enterSensitiveInterval({
                      threadId: input.scope.thread.threadId,
                      tabId: tracked.tabId,
                      reason: "secretTaint",
                    })
                    .pipe(Effect.ignore),
                );
              }
              if (step.submit === true) {
                const pressed = await invokeBroker("press", { key: "Enter" });
                if (pressed.status !== "delivered") return pressed;
              }
              return deliveredOutcome({
                data: { secretFilled: true, sensitiveLocked: true },
                nativeStatus: "secret_filled",
              });
            } finally {
              ServerBrowserPage.discardBlindSecret(slot);
            }
          }
          case "invokeMenu":
            return refusedOutcome(
              "invalid_argument",
              "invokeMenu is only supported on the native desktop surface",
            );
        }
      },
      observe: (observeOptions) => observeBrowser(observeOptions),
    };
  };

  const buildMobileExecutor = (
    input: CuaRunBatchInput,
    descriptor: ArbiterTargetDescriptor,
    targetKey: string,
    gate: CuaEgressGate,
    onAxSnapshot: (snapshot: AxTreeSnapshot) => void,
  ): CuaBatchExecutor => {
    const mobileHostId = DeviceHostId.make(
      descriptor.hostId === "local" ? LOCAL_DEVICE_HOST_ID : descriptor.hostId,
    );
    const mobileDeviceId = DeviceId.make(descriptor.targetId);
    let observationRevision = 0;

    const runMobileAction = async (
      action: MobileAgentAction,
      ctx: CuaBatchStepDispatchContext,
    ): Promise<CuaActionOutcome> => {
      if (Option.isNone(deviceServiceOpt) || deviceServiceOpt.value.runAgentAction === undefined) {
        return refusedOutcome(
          "target_not_found",
          "DeviceService mobile action runner is unavailable",
        );
      }
      if (input.scope !== undefined && !input.scope.capabilities.has("device")) {
        return refusedOutcome(
          "permission_denied",
          "Mobile device capability is not enabled for this thread",
        );
      }
      const threadId = input.scope?.thread.threadId ?? (input.sessionId as unknown as never);
      const outcome = await runPromise(
        deviceServiceOpt.value
          .runAgentAction({
            threadId,
            hostId: mobileHostId,
            deviceId: mobileDeviceId,
            action,
            ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
          })
          .pipe(
            Effect.map(mapMobileResultToOutcome),
            Effect.catch((error) =>
              Effect.succeed(
                refusedOutcome("native_refused", error.message, { nativeStatus: error._tag }),
              ),
            ),
          ),
      );
      if (outcome.status === "delivered" && action.type === "snapshot") {
        observationRevision += 1;
        const ax = extractAxSnapshotFromUnknown(
          descriptor.targetId,
          `mobile:${descriptor.targetId}:rev:${observationRevision}`,
          observationRevision,
          isObjectRecord(outcome.data) ? outcome.data.evidence : undefined,
        );
        if (ax !== undefined) onAxSnapshot(ax);
      }
      return outcome;
    };

    const syncMobileSensitiveLock = async (): Promise<void> => {
      if (
        Option.isNone(deviceServiceOpt) ||
        deviceServiceOpt.value.isSensitiveLocked === undefined
      ) {
        return;
      }
      const locked = await runPromise(
        deviceServiceOpt.value
          .isSensitiveLocked({ hostId: mobileHostId, deviceId: mobileDeviceId })
          .pipe(Effect.orElseSucceed(() => false)),
      );
      if (locked) {
        gate.enterSensitive("mobile_sensitive_lock");
      }
    };

    return {
      egressGate: gate,
      getLiveState: async () => {
        await syncMobileSensitiveLock();
        return {
          surface: "mobile",
          hostId: descriptor.hostId,
          targetId: descriptor.targetId,
          controlGeneration: arbiter.getTargetState(targetKey)?.controlGeneration ?? 1,
          observationRevision,
          rootId: `mobile:${descriptor.targetId}:rev:${observationRevision}`,
        };
      },
      executeStep: async (step, ctx) => {
        const blocked = checkStepBlockedUrl(step);
        if (blocked !== undefined) {
          return refusedOutcome(
            "blocked_origin",
            `Blocked Stripe Link approval origin on mobile surface: ${blocked}`,
          );
        }
        const refErr = validateStepRefSyntax(step);
        if (refErr !== undefined) {
          return refusedOutcome("invalid_argument", refErr);
        }

        switch (step.kind) {
          case "click":
            return runMobileAction(
              {
                type: "tap",
                ...(step.ref !== undefined ? { ref: normalizeMobileRef(step.ref) } : {}),
                ...(step.point !== undefined ? { x: step.point.x, y: step.point.y } : {}),
                ...(step.clickCount !== undefined ? { count: step.clickCount } : {}),
              },
              ctx,
            );
          case "type": {
            const typed = await runMobileAction(
              {
                type: "type",
                text: step.text,
                ...(step.ref !== undefined ? { ref: normalizeMobileRef(step.ref) } : {}),
                ...(step.clearFirst !== undefined ? { clear: step.clearFirst } : {}),
              },
              ctx,
            );
            if (typed.status !== "delivered" || step.submit !== true) return typed;
            return runMobileAction({ type: "key", key: "enter" }, ctx);
          }
          case "setValue":
            return runMobileAction(
              {
                type: "type",
                text: step.value,
                ref: normalizeMobileRef(step.ref),
                clear: true,
              },
              ctx,
            );
          case "press":
            return runMobileAction({ type: "key", key: step.key.toLowerCase() }, ctx);
          case "scroll": {
            const dy = step.deltaY ?? 0;
            const dx = step.deltaX ?? 0;
            const direction =
              Math.abs(dy) >= Math.abs(dx) ? (dy >= 0 ? "down" : "up") : dx >= 0 ? "right" : "left";
            return runMobileAction({ type: "scroll", direction }, ctx);
          }
          case "drag":
            if (step.fromPoint === undefined || step.toPoint === undefined) {
              return refusedOutcome(
                "invalid_argument",
                "Mobile drag requires fromPoint and toPoint coordinates",
              );
            }
            return runMobileAction(
              {
                type: "swipe",
                x1: step.fromPoint.x,
                y1: step.fromPoint.y,
                x2: step.toPoint.x,
                y2: step.toPoint.y,
              },
              ctx,
            );
          case "wait":
            return runMobileAction(
              {
                type: "wait",
                ...(step.waitForText !== undefined ? { text: step.waitForText } : {}),
                ...(step.timeoutMs !== undefined ? { timeoutMs: step.timeoutMs } : {}),
                ...(step.quietWindowMs !== undefined ? { quietMs: step.quietWindowMs } : {}),
              },
              ctx,
            );
          case "observe": {
            await syncMobileSensitiveLock();
            const egressCheck = gate.assertEgressAllowed("observe");
            if (!egressCheck.allowed) return egressCheck.outcome;
            return runMobileAction({ type: "snapshot", interactiveOnly: true }, ctx);
          }
          case "fillSecretRef": {
            const consumed = await consumeSecretAsync(
              step.secretRef,
              input.projectId,
              input.scope,
              gate,
            );
            if (consumed.status !== "delivered" || consumed.data === undefined) {
              return consumed;
            }
            if (
              Option.isSome(deviceServiceOpt) &&
              deviceServiceOpt.value.enterSensitiveInterval !== undefined
            ) {
              await runPromise(
                deviceServiceOpt.value
                  .enterSensitiveInterval({
                    hostId: mobileHostId,
                    deviceId: mobileDeviceId,
                    reason: "secret_fill",
                  })
                  .pipe(Effect.ignore),
              );
            }
            const filled = await runMobileAction(
              {
                type: "type",
                text: consumed.data,
                ref: normalizeMobileRef(step.ref),
                clear: true,
                sensitive: true,
              },
              ctx,
            );
            if (filled.status !== "delivered") return filled;
            if (step.submit === true) {
              const pressed = await runMobileAction({ type: "key", key: "enter" }, ctx);
              if (pressed.status !== "delivered") return pressed;
            }
            return deliveredOutcome({
              data: { secretFilled: true, sensitiveLocked: true },
              nativeStatus: "secret_filled",
            });
          }
          case "invokeMenu":
          case "select":
            return refusedOutcome(
              "invalid_argument",
              `Step kind "${step.kind}" is not supported on mobile surface`,
            );
        }
      },
      observe: async (_observeOptions, ctx) => {
        await syncMobileSensitiveLock();
        const egressCheck = gate.assertEgressAllowed("observe");
        if (!egressCheck.allowed) return egressCheck.outcome;
        return runMobileAction({ type: "snapshot", interactiveOnly: true }, ctx);
      },
    };
  };

  const buildChromeExecutor = (
    input: CuaRunBatchInput,
    descriptor: ArbiterTargetDescriptor,
    targetKey: string,
    onAxSnapshot: (snapshot: AxTreeSnapshot) => void,
  ): CuaBatchExecutor => {
    const relay = resolveChromeRelay(input.sessionId, input.targetId);
    const gate = relay?.egressGate ?? getGateForTarget("chrome", targetKey);
    const requestedTabId = typeof input.tabId === "number" ? input.tabId : undefined;
    let lastElements = new Map<string, CuaBatchObservedElement>();
    let lastRootId: string | undefined;

    const resolveTab = () => {
      if (relay === undefined) return undefined;
      const attached = relay.listAttachedTabs();
      if (requestedTabId !== undefined) {
        return attached.find((tab) => tab.tabId === requestedTabId);
      }
      return attached[0];
    };

    const buildChromeTargetRef = (opaqueRef?: string): CuaTargetRef | undefined => {
      if (relay === undefined) return undefined;
      const tab = resolveTab();
      if (tab === undefined) return undefined;
      return {
        surface: "chrome",
        hostId: relay.hostId,
        targetId: tab.targetId,
        controlGeneration: relay.getControlGeneration(),
        observationRevision: relay.getObservationRevision(),
        ...(lastRootId !== undefined ? { rootId: lastRootId } : {}),
        ...(opaqueRef !== undefined ? { opaqueRef } : {}),
      };
    };

    const observeChromeTab = async (
      observeOptions: CuaBatchFinalObserveOptions,
    ): Promise<CuaActionOutcome> => {
      if (relay === undefined) {
        return refusedOutcome("disconnected", "No Chrome relay is connected for this session");
      }
      const tab = resolveTab();
      if (tab === undefined) {
        return refusedOutcome("unshared_tab", "No attached Chrome tab available");
      }
      const observed = await relay.observeTab(tab.tabId, {
        includeScreenshot: observeOptions.includeScreenshot,
      });
      if (observed.status !== "delivered" || observed.data === undefined) {
        return observed;
      }
      lastRootId = observed.data.rootId;
      lastElements = new Map(
        observed.data.elements.map((el) => [
          el.opaqueRef,
          {
            ref: el.opaqueRef,
            role: el.fingerprint.role,
            ...(el.fingerprint.name !== undefined ? { name: el.fingerprint.name } : {}),
            ...(el.fingerprint.enabled !== undefined ? { enabled: el.fingerprint.enabled } : {}),
          },
        ]),
      );
      onAxSnapshot({
        targetId: observed.data.targetRef.targetId,
        rootId: observed.data.rootId,
        revision: observed.data.targetRef.observationRevision,
        isFrontmost: true,
        nodes: observed.data.elements.map((el, idx) => ({
          id: el.opaqueRef,
          parentId: null,
          siblingIndex: idx,
          role: el.fingerprint.role,
          name: el.fingerprint.name ?? "",
          ...(el.bounds !== undefined ? { bounds: el.bounds } : {}),
        })),
      });
      return deliveredOutcome({
        data: sanitizeJsonValue(observed.data),
        nativeStatus: "observed",
      });
    };

    return {
      egressGate: gate,
      getLiveState: () => {
        const tab = resolveTab();
        return {
          surface: "chrome",
          hostId: relay?.hostId ?? descriptor.hostId,
          targetId: tab?.targetId ?? descriptor.targetId,
          controlGeneration: arbiter.getTargetState(targetKey)?.controlGeneration ?? 1,
          observationRevision: relay?.getObservationRevision() ?? 0,
          ...(lastRootId !== undefined ? { rootId: lastRootId } : {}),
          ...(tab !== undefined ? { url: tab.url } : {}),
          elements: lastElements,
        };
      },
      executeStep: async (step, ctx) => {
        if (relay === undefined) {
          return refusedOutcome("disconnected", "No Chrome relay is connected for this session");
        }
        const blocked = checkStepBlockedUrl(step);
        if (blocked !== undefined) {
          return refusedOutcome(
            "blocked_origin",
            `Blocked Stripe Link approval origin on Chrome relay: ${blocked}`,
          );
        }
        const refErr = validateStepRefSyntax(step);
        if (refErr !== undefined) {
          return refusedOutcome("invalid_argument", refErr);
        }
        const tab = resolveTab();
        if (tab === undefined) {
          return refusedOutcome("unshared_tab", "No attached Chrome tab available");
        }
        const ref = buildChromeTargetRef("ref" in step ? step.ref : undefined);
        if (ref === undefined) {
          return refusedOutcome("target_not_found", "Unable to build Chrome targetRef");
        }
        const dispatchCtx = {
          ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
          expectedControlGeneration: relay.getControlGeneration(),
        };

        switch (step.kind) {
          case "observe":
            return observeChromeTab({
              includeScreenshot: step.includeScreenshot,
              includeAccessibilityTree: step.includeAccessibilityTree,
            });
          case "click":
            return relay.sendTabCommand(
              tab.tabId,
              {
                targetRef: ref,
                method: "Input.dispatchMouseEvent",
                params: {
                  type: "mousePressed",
                  button: step.button ?? "left",
                  clickCount: step.clickCount ?? 1,
                  ...(step.point !== undefined ? { x: step.point.x, y: step.point.y } : {}),
                  ...(step.ref !== undefined ? { ref: step.ref } : {}),
                },
                ...(step.point !== undefined ? { point: step.point } : {}),
                ...(step.pointUnit !== undefined ? { pointUnit: step.pointUnit } : {}),
              },
              dispatchCtx,
            );
          case "type":
            return relay.sendTabCommand(
              tab.tabId,
              {
                targetRef: ref,
                method: "Input.insertText",
                params: { text: step.text, ...(step.ref !== undefined ? { ref: step.ref } : {}) },
              },
              dispatchCtx,
            );
          case "setValue":
            return relay.sendTabCommand(
              tab.tabId,
              {
                targetRef: ref,
                method: "Input.insertText",
                params: { text: step.value, ref: step.ref, clearFirst: true },
              },
              dispatchCtx,
            );
          case "press":
            return relay.sendTabCommand(
              tab.tabId,
              {
                targetRef: ref,
                method: "Input.dispatchKeyEvent",
                params: {
                  key: step.key,
                  ...(step.modifiers !== undefined ? { modifiers: step.modifiers } : {}),
                },
              },
              dispatchCtx,
            );
          case "fillSecretRef": {
            const consumed = await consumeSecretAsync(
              step.secretRef,
              input.projectId,
              input.scope,
              relay.egressGate,
              tab.url,
            );
            if (consumed.status !== "delivered" || consumed.data === undefined) {
              return consumed;
            }
            const filled = await relay.sendTabCommand(
              tab.tabId,
              {
                targetRef: ref,
                method: "Input.insertText",
                params: { text: consumed.data, ref: step.ref, sensitive: true },
              },
              dispatchCtx,
            );
            if (filled.status !== "delivered") return filled;
            return deliveredOutcome({
              data: { secretFilled: true, sensitiveLocked: true },
              nativeStatus: "secret_filled",
            });
          }
          default:
            return refusedOutcome(
              "invalid_argument",
              `Step kind "${step.kind}" is not supported on Chrome relay batch`,
            );
        }
      },
      observe: (observeOptions) => observeChromeTab(observeOptions),
    };
  };

  const buildDesktopExecutor = (
    input: CuaRunBatchInput,
    descriptor: ArbiterTargetDescriptor,
    targetKey: string,
    onAxSnapshot: (snapshot: AxTreeSnapshot) => void,
  ): CuaBatchExecutor => {
    const windowIdBig = parseWindowId(input.windowId);
    const gate = getGateForTarget("desktop", targetKey);

    const getAdapterOrRefusal = async (): Promise<
      | { readonly ok: true; readonly adapter: DesktopCuaAdapterLike }
      | { readonly ok: false; readonly outcome: CuaActionOutcome }
    > => {
      const loaded = await loadDesktopAdapterAsync();
      if (loaded.kind !== "ready") {
        return {
          ok: false,
          outcome: refusedOutcome(
            loaded.kind === "not_installed" ? "native_refused" : "permission_denied",
            loaded.detail,
            { nativeStatus: loaded.kind },
          ),
        };
      }
      return { ok: true, adapter: loaded.adapter };
    };

    const getTrackedWindow = (): TrackedDesktopWindow | undefined =>
      desktopWindows.get(descriptor.targetId);

    const observeDesktopTarget = async (
      observeOptions: CuaBatchFinalObserveOptions,
      signal?: AbortSignal,
    ): Promise<CuaActionOutcome> => {
      const resolved = await getAdapterOrRefusal();
      if (!resolved.ok) return resolved.outcome;
      const adapter = resolved.adapter;

      if (input.pid !== undefined && windowIdBig !== undefined) {
        const obs = await adapter.observeWindow(input.pid, windowIdBig, {
          includeAccessibilityTree: observeOptions.includeAccessibilityTree ?? true,
          includeScreenshot: observeOptions.includeScreenshot ?? false,
          threadId: input.scope?.thread.threadId,
          signal,
        });
        if (obs.status !== "delivered" || obs.data === undefined) {
          return obs;
        }
        const trackedWin: TrackedDesktopWindow = {
          pid: input.pid,
          windowId: windowIdBig,
          targetId: obs.data.targetRef.targetId,
          ...(obs.data.appName !== undefined ? { appName: obs.data.appName } : {}),
          observationRevision: obs.data.targetRef.observationRevision,
          rootId: obs.data.rootId,
          elements: new Map(
            obs.data.elements.map((el) => [
              el.opaqueRef,
              {
                ref: el.opaqueRef,
                role: el.fingerprint.role,
                ...(el.fingerprint.name !== undefined ? { name: el.fingerprint.name } : {}),
                ...(el.fingerprint.enabled !== undefined
                  ? { enabled: el.fingerprint.enabled }
                  : {}),
                ...(el.fingerprint.automationId !== undefined
                  ? { automationId: el.fingerprint.automationId }
                  : {}),
              },
            ]),
          ),
        };
        desktopWindows.set(descriptor.targetId, trackedWin);
        desktopWindows.set(obs.data.targetRef.targetId, trackedWin);
        cacheDesktopWindowLabel(descriptor.targetId, obs.data.appName);
        cacheDesktopWindowLabel(obs.data.targetRef.targetId, obs.data.appName);
        onAxSnapshot(desktopWindowToAxSnapshot(obs.data));
        return deliveredOutcome({
          data: sanitizeJsonValue(obs.data),
          nativeStatus: "observed",
        });
      }

      const desktopObs = await adapter.observeDesktop({ signal });
      if (desktopObs.status !== "delivered" || desktopObs.data === undefined) {
        return desktopObs;
      }
      return deliveredOutcome({
        data: sanitizeJsonValue(desktopObs.data),
        nativeStatus: "observed",
      });
    };

    return {
      egressGate: gate,
      getLiveState: () => {
        const trackedWin = getTrackedWindow();
        const loaded = desktopLoadState.kind === "ready" ? desktopLoadState.adapter : undefined;
        return {
          surface: "desktop",
          hostId: loaded?.hostId ?? descriptor.hostId,
          targetId: trackedWin?.targetId ?? descriptor.targetId,
          controlGeneration: arbiter.getTargetState(targetKey)?.controlGeneration ?? 1,
          observationRevision:
            trackedWin?.observationRevision ?? loaded?.getObservationRevision() ?? 0,
          ...(trackedWin !== undefined ? { rootId: trackedWin.rootId } : {}),
          ...(trackedWin?.url !== undefined ? { url: trackedWin.url } : {}),
          ...(trackedWin !== undefined ? { elements: trackedWin.elements } : {}),
        };
      },
      executeStep: async (step, ctx) => {
        const blocked = checkStepBlockedUrl(step);
        if (blocked !== undefined) {
          return refusedOutcome(
            "blocked_origin",
            `Blocked Stripe Link approval origin on desktop surface: ${blocked}`,
          );
        }
        const refErr = validateStepRefSyntax(step);
        if (refErr !== undefined) {
          return refusedOutcome("invalid_argument", refErr);
        }
        const resolved = await getAdapterOrRefusal();
        if (!resolved.ok) return resolved.outcome;
        const adapter = resolved.adapter;

        if (step.kind === "observe") {
          return observeDesktopTarget(
            {
              includeScreenshot: step.includeScreenshot,
              includeAccessibilityTree: step.includeAccessibilityTree,
            },
            ctx.signal,
          );
        }

        const trackedWin = getTrackedWindow();
        const resolvedTargetId = trackedWin?.targetId ?? descriptor.targetId;
        const baseRef: CuaTargetRef = {
          surface: "desktop",
          hostId: adapter.hostId,
          targetId: resolvedTargetId,
          controlGeneration: adapter.getControlGeneration(),
          observationRevision: trackedWin?.observationRevision ?? adapter.getObservationRevision(),
          ...(trackedWin !== undefined ? { rootId: trackedWin.rootId } : {}),
          ...(step.targetRef !== undefined ? step.targetRef : {}),
        };
        const dispatchCtx = {
          ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
          expectedControlGeneration: adapter.getControlGeneration(),
        };

        switch (step.kind) {
          case "click": {
            if (step.point !== undefined) {
              return adapter.clickCoordinates(baseRef, step.point, dispatchCtx, {
                unit: step.pointUnit,
              });
            }
            if (step.ref !== undefined) {
              return adapter.clickElement({ ...baseRef, opaqueRef: step.ref }, dispatchCtx);
            }
            return refusedOutcome("invalid_argument", "Desktop click requires ref or point");
          }
          case "type": {
            const typed = await adapter.typeText(baseRef, step.text, dispatchCtx);
            const typedDispatched =
              typed.status === "delivered" || isBatchContinuableUnverifiableStep(typed);
            if (!typedDispatched || step.submit !== true) {
              return typed;
            }
            return adapter.pressKey(baseRef, "Return", dispatchCtx);
          }
          case "setValue":
            return adapter.typeText(baseRef, step.value, dispatchCtx);
          case "press":
            return adapter.pressKey(baseRef, step.key, dispatchCtx, step.modifiers);
          case "scroll":
            return adapter.scroll(
              step.ref !== undefined ? { ...baseRef, opaqueRef: step.ref } : baseRef,
              { deltaX: step.deltaX, deltaY: step.deltaY, point: step.point },
              dispatchCtx,
            );
          case "invokeMenu":
            return adapter.invokeMenu(baseRef, step.path, dispatchCtx);
          case "fillSecretRef": {
            const consumed = await consumeSecretAsync(
              step.secretRef,
              input.projectId,
              input.scope,
              adapter.egressGate,
            );
            if (consumed.status !== "delivered" || consumed.data === undefined) {
              return consumed;
            }
            const typed = await adapter.typeText(baseRef, consumed.data, dispatchCtx, {
              isSecret: true,
            });
            if (typed.status !== "delivered" && !isBatchContinuableUnverifiableStep(typed)) {
              return typed;
            }
            if (step.submit === true) {
              const pressed = await adapter.pressKey(baseRef, "Return", dispatchCtx);
              if (pressed.status !== "delivered" && !isBatchContinuableUnverifiableStep(pressed)) {
                return pressed;
              }
            }
            return deliveredOutcome({
              data: { secretFilled: true, sensitiveLocked: true },
              nativeStatus: "secret_filled",
            });
          }
          default:
            return refusedOutcome(
              "invalid_argument",
              `Step kind "${step.kind}" is not supported on native desktop batch`,
            );
        }
      },
      observe: (observeOptions, ctx) => observeDesktopTarget(observeOptions, ctx.signal),
    };
  };

  const runBatch: CuaServiceShape["runBatch"] = Effect.fn("CuaService.runBatch")(function* (input) {
    trackThreadSession(input);
    const windowIdBig = parseWindowId(input.windowId);
    const resolvedTargetId =
      input.targetId ??
      (input.surface === "desktop" && input.pid !== undefined && windowIdBig !== undefined
        ? `window:${input.pid}:${windowIdBig.toString()}`
        : input.surface === "desktop"
          ? "desktop"
          : typeof input.tabId === "string" || typeof input.tabId === "number"
            ? String(input.tabId)
            : "default");

    const descriptor: ArbiterTargetDescriptor = {
      surface: input.surface,
      hostId: input.hostId ?? defaultHostId,
      targetId: resolvedTargetId,
      ...(input.surface === "desktop"
        ? { osSessionId: input.osSessionId ?? defaultOsSessionId }
        : {}),
    };
    const targetKey = formatArbiterTargetKey(descriptor);
    const observerId = input.observerId ?? input.sessionId;
    const gate = getGateForTarget(input.surface, targetKey);

    let lastAxSnapshot: AxTreeSnapshot | undefined;
    const onAxSnapshot = (snap: AxTreeSnapshot) => {
      lastAxSnapshot = snap;
    };

    const executor: CuaBatchExecutor =
      input.surface === "browser"
        ? buildBrowserExecutor(input, descriptor, targetKey, gate, onAxSnapshot)
        : input.surface === "mobile"
          ? buildMobileExecutor(input, descriptor, targetKey, gate, onAxSnapshot)
          : input.surface === "chrome"
            ? buildChromeExecutor(input, descriptor, targetKey, onAxSnapshot)
            : buildDesktopExecutor(input, descriptor, targetKey, onAxSnapshot);

    const runner = new CuaBatchRunner(executor, { egressGate: executor.egressGate ?? gate });

    // Fail closed before dispatching if any step references a blocked Link origin or malformed ref.
    for (let i = 0; i < input.steps.length; i += 1) {
      const step = input.steps[i]!;
      const blocked = checkStepBlockedUrl(step);
      if (blocked !== undefined) {
        const hygieneGates = collectEgressGates(executor.egressGate ?? gate);
        const refused = sanitizeHygieneValue(
          refusedOutcome(
            "blocked_origin",
            `Blocked Stripe Link approval origin on ${input.surface} surface: ${blocked}`,
            { details: { stepIndex: i, url: blocked } },
          ),
          hygieneGates,
        ) as CuaBatchResult["outcome"];
        const controlGeneration = arbiter.getTargetState(targetKey)?.controlGeneration ?? 1;
        return {
          surface: input.surface,
          targetKey,
          controlGeneration,
          observationRevision: 0,
          outcome: refused,
          committedSteps: 0,
          totalSteps: input.steps.length,
          failedStepIndex: i,
          prohibitAutoRetry: false,
          stepReceipts: [],
          finalObservationSuppressed: false,
          sensitiveSuppressed: false,
          receipt: formatHygieneReceipt(
            refused,
            {
              action: "cua_batch",
              surface: input.surface,
              targetId: descriptor.targetId,
              controlGeneration,
              observationRevision: 0,
              committedSteps: 0,
              totalSteps: input.steps.length,
              failedStepIndex: i,
            },
            hygieneGates,
          ),
        };
      }
      const refErr = validateStepRefSyntax(step);
      if (refErr !== undefined) {
        const hygieneGates = collectEgressGates(executor.egressGate ?? gate);
        const refused = sanitizeHygieneValue(
          refusedOutcome("invalid_argument", refErr, { details: { stepIndex: i } }),
          hygieneGates,
        ) as CuaBatchResult["outcome"];
        const controlGeneration = arbiter.getTargetState(targetKey)?.controlGeneration ?? 1;
        return {
          surface: input.surface,
          targetKey,
          controlGeneration,
          observationRevision: 0,
          outcome: refused,
          committedSteps: 0,
          totalSteps: input.steps.length,
          failedStepIndex: i,
          prohibitAutoRetry: false,
          stepReceipts: [],
          finalObservationSuppressed: false,
          sensitiveSuppressed: false,
          receipt: formatHygieneReceipt(
            refused,
            {
              action: "cua_batch",
              surface: input.surface,
              targetId: descriptor.targetId,
              controlGeneration,
              observationRevision: 0,
              committedSteps: 0,
              totalSteps: input.steps.length,
              failedStepIndex: i,
            },
            hygieneGates,
          ),
        };
      }
    }

    return yield* Effect.promise(async (fiberSignal) => {
      const effectiveSignal = input.signal ?? fiberSignal;
      const startEpoch = getTurnEpoch(input.sessionId);
      let batchResult: CuaBatchResult | undefined;

      const leaseOutcome = await arbiter.execute(
        {
          ...descriptor,
          agentSessionId: input.sessionId,
          ...(input.expectedControlGeneration !== undefined
            ? { expectedControlGeneration: input.expectedControlGeneration }
            : {}),
          signal: effectiveSignal,
        },
        async (leaseCtx) => {
          lastSessionByTargetKey.set(targetKey, input.sessionId);
          if (input.surface === "desktop" && desktopLoadState.kind === "ready") {
            markSessionTouchedDesktop(input.sessionId, startEpoch);
          }
          batchResult = await runner.run({
            steps: input.steps,
            ...(input.targetRef !== undefined ? { targetRef: input.targetRef } : {}),
            expectedControlGeneration: leaseCtx.controlGeneration,
            ...(input.expectedObservationRevision !== undefined
              ? { expectedObservationRevision: input.expectedObservationRevision }
              : {}),
            signal: leaseCtx.signal,
            egressGate: executor.egressGate ?? gate,
            ...(input.finalObserve !== undefined ? { finalObserve: input.finalObserve } : {}),
          });
          return batchResult.outcome;
        },
      );

      const finalState = arbiter.getTargetState(targetKey);
      const liveAfter = await executor.getLiveState();
      const controlGeneration = finalState?.controlGeneration ?? liveAfter.controlGeneration;
      const observationRevision = liveAfter.observationRevision;

      let axDiff: CuaAxDiffSummary | undefined;
      if (
        lastAxSnapshot !== undefined &&
        batchResult !== undefined &&
        !batchResult.finalObservationSuppressed
      ) {
        const diffObs = axDiffStore.recordAndObserve(lastAxSnapshot, observerId, {
          forceFull: input.forceFullDiff,
        });
        axDiff = toAxDiffSummary(diffObs);
      }

      const finalOutcome = (batchResult?.outcome ?? leaseOutcome) as CuaBatchResult["outcome"];
      const finalObservationSuppressed = batchResult?.finalObservationSuppressed ?? false;
      const sensitiveSuppressed =
        finalObservationSuppressed ||
        isSensitiveRefusalOutcome(finalOutcome) ||
        isSensitiveRefusalOutcome(batchResult?.finalObservationSuppressionOutcome);

      const committedSteps = batchResult?.committedSteps ?? 0;
      const totalSteps = batchResult?.totalSteps ?? input.steps.length;
      const hygieneGates = collectEgressGates(executor.egressGate ?? gate);

      let batchObservations = 0;
      let batchActions = 0;
      let batchSensitivePauses = 0;
      if (batchResult !== undefined) {
        for (const stepReceipt of batchResult.stepReceipts) {
          if (stepReceipt.kind === "observe") {
            if (stepReceipt.outcome.status === "delivered") {
              batchObservations += 1;
            } else if (isSensitiveRefusalOutcome(stepReceipt.outcome)) {
              batchSensitivePauses += 1;
            }
          } else if (
            stepReceipt.outcome.status === "delivered" ||
            stepReceipt.outcome.status === "partial" ||
            stepReceipt.outcome.status === "unknown"
          ) {
            batchActions += 1;
          } else if (isSensitiveRefusalOutcome(stepReceipt.outcome)) {
            batchSensitivePauses += 1;
          }
        }
        if (batchResult.finalObservation !== undefined && !finalObservationSuppressed) {
          batchObservations += 1;
        }
        if (finalObservationSuppressed) {
          batchSensitivePauses += 1;
        }
      } else if (isSensitiveRefusalOutcome(finalOutcome)) {
        batchSensitivePauses += 1;
      }

      let activityTargetId = descriptor.targetId;
      let preferredLabel: string | undefined;
      if (input.surface === "desktop") {
        preferredLabel =
          desktopWindows.get(descriptor.targetId)?.appName ??
          desktopWindowLabels.get(descriptor.targetId);
      } else if (input.surface === "chrome") {
        const resolvedTabId =
          typeof input.tabId === "number"
            ? input.tabId
            : typeof input.tabId === "string" && /^\d+$/u.test(input.tabId)
              ? Number.parseInt(input.tabId, 10)
              : resolveChromeRelay(input.sessionId, input.targetId)?.listAttachedTabs()[0]?.tabId;
        if (resolvedTabId !== undefined) {
          activityTargetId = String(resolvedTabId);
          preferredLabel = `Chrome tab ${resolvedTabId}`;
        }
      }

      if (batchObservations > 0 || batchActions > 0) {
        recordTargetTurnActivity({
          sessionId: input.sessionId,
          surface: input.surface,
          targetId: activityTargetId,
          preferredLabel,
          observations: batchObservations,
          actions: batchActions,
          targetKey,
          expectedEpoch: startEpoch,
          gates: hygieneGates,
        });
      }
      if (batchSensitivePauses > 0) {
        recordSessionSensitivePause(input.sessionId, batchSensitivePauses, startEpoch);
      }
      const sanitizedOutcome = sanitizeHygieneValue(
        finalOutcome,
        hygieneGates,
      ) as CuaBatchResult["outcome"];
      const sanitizedAxDiff = sanitizeAxDiff(axDiff, hygieneGates);
      const receipt = formatHygieneReceipt(
        sanitizedOutcome,
        {
          action: "cua_batch",
          surface: input.surface,
          targetId: descriptor.targetId,
          controlGeneration,
          observationRevision,
          committedSteps,
          totalSteps,
          ...(batchResult?.failedStepIndex !== undefined
            ? { failedStepIndex: batchResult.failedStepIndex }
            : {}),
          ...(batchResult?.ambiguousStepIndex !== undefined
            ? { ambiguousStepIndex: batchResult.ambiguousStepIndex }
            : {}),
        },
        hygieneGates,
      );

      return {
        surface: input.surface,
        targetKey,
        controlGeneration,
        observationRevision,
        outcome: sanitizedOutcome,
        committedSteps,
        totalSteps,
        ...(batchResult?.failedStepIndex !== undefined
          ? { failedStepIndex: batchResult.failedStepIndex }
          : {}),
        ...(batchResult?.ambiguousStepIndex !== undefined
          ? { ambiguousStepIndex: batchResult.ambiguousStepIndex }
          : {}),
        prohibitAutoRetry: batchResult?.prohibitAutoRetry ?? finalOutcome.status === "unknown",
        stepReceipts: (batchResult?.stepReceipts ?? []).map(
          (item) =>
            sanitizeHygieneValue(item, hygieneGates) as CuaBatchResult["stepReceipts"][number],
        ),
        ...(batchResult?.finalObservation !== undefined && !finalObservationSuppressed
          ? { finalObservation: sanitizeHygieneValue(batchResult.finalObservation, hygieneGates) }
          : {}),
        finalObservationSuppressed,
        ...(batchResult?.finalObservationSuppressionOutcome !== undefined
          ? {
              finalObservationSuppressionOutcome: sanitizeHygieneValue(
                batchResult.finalObservationSuppressionOutcome,
                hygieneGates,
              ) as CuaBatchResult["finalObservationSuppressionOutcome"],
            }
          : {}),
        sensitiveSuppressed,
        ...(sanitizedAxDiff !== undefined ? { axDiff: sanitizedAxDiff } : {}),
        receipt,
      };
    });
  });

  const desktopAction: CuaServiceShape["desktopAction"] = Effect.fn("CuaService.desktopAction")(
    function* (input) {
      trackThreadSession(input);
      const windowIdBig = parseWindowId(input.windowId);
      const resolvedTargetId =
        input.targetId ??
        (input.pid !== undefined && windowIdBig !== undefined
          ? `window:${input.pid}:${windowIdBig.toString()}`
          : "desktop");
      const descriptor: ArbiterTargetDescriptor = {
        surface: "desktop",
        hostId: input.hostId ?? defaultHostId,
        targetId: resolvedTargetId,
        osSessionId: input.osSessionId ?? defaultOsSessionId,
      };
      const targetKey = formatArbiterTargetKey(descriptor);
      const observerId = input.observerId ?? input.sessionId;

      return yield* Effect.promise(async (fiberSignal) => {
        const effectiveSignal = input.signal ?? fiberSignal;
        const startEpoch = getTurnEpoch(input.sessionId);
        const makeResult = (
          outcome: CuaActionOutcome,
          extras?: {
            readonly desktopStatus?: DesktopAvailabilityStatus | undefined;
            readonly axDiff?: CuaAxDiffSummary | undefined;
          },
        ): CuaDesktopActionResult => {
          const controlGeneration = arbiter.getTargetState(targetKey)?.controlGeneration ?? 1;
          const observationRevision =
            desktopWindows.get(resolvedTargetId)?.observationRevision ??
            (desktopLoadState.kind === "ready"
              ? desktopLoadState.adapter.getObservationRevision()
              : 0);
          const hygieneGates = collectEgressGates(getGateForTarget("desktop", targetKey));
          const sanitizedOutcome = sanitizeHygieneValue(outcome, hygieneGates) as CuaActionOutcome;
          const sanitizedAxDiff = sanitizeAxDiff(extras?.axDiff, hygieneGates);
          return {
            action: input.action,
            targetKey,
            controlGeneration,
            observationRevision,
            outcome: sanitizedOutcome,
            sensitiveSuppressed: isSensitiveRefusalOutcome(outcome),
            ...(extras?.desktopStatus !== undefined ? { desktopStatus: extras.desktopStatus } : {}),
            ...(sanitizedAxDiff !== undefined ? { axDiff: sanitizedAxDiff } : {}),
            receipt: formatHygieneReceipt(
              sanitizedOutcome,
              {
                action: `cua_desktop:${input.action}`,
                surface: "desktop",
                targetId: resolvedTargetId,
                controlGeneration,
                observationRevision,
              },
              hygieneGates,
            ),
          };
        };

        if (input.targetUrl !== undefined && isBlockedApprovalUrl(input.targetUrl)) {
          return makeResult(
            refusedOutcome(
              "blocked_origin",
              `Refused desktop action targeting blocked Stripe Link approval URL: ${input.targetUrl}`,
            ),
          );
        }

        if (input.ref !== undefined) {
          const stripped = extractStrippedRef(input.ref);
          if (stripped !== undefined) {
            return makeResult(
              refusedOutcome(
                "invalid_argument",
                formatSelfTeachingError({
                  code: "invalid_argument",
                  message: `Invalid ref "${input.ref}" for cua_desktop action=${input.action}.`,
                  refArg: input.ref,
                  topic: "refs",
                }),
              ),
            );
          }
        }

        if (input.action === "takeover") {
          const takeover = arbiter.takeHumanControl(descriptor);
          if (desktopLoadState.kind === "ready") {
            await desktopLoadState.adapter.beginHumanTakeover({ sensitive: input.sensitive });
          } else if (input.sensitive === true) {
            desktopEgressGate.enterSensitive("human_takeover");
          }
          recordSessionHumanTakeover(input.sessionId, {
            sensitive: input.sensitive,
            expectedEpoch: startEpoch,
          });
          return makeResult(
            deliveredOutcome({
              data: {
                ...takeover,
                sensitiveLocked:
                  desktopLoadState.kind === "ready"
                    ? desktopLoadState.adapter.egressGate.isSensitive()
                    : desktopEgressGate.isSensitive(),
              },
              nativeStatus: "human_takeover",
            }),
          );
        }

        if (input.action === "release") {
          const wasHuman = arbiter.getTargetState(targetKey)?.owner === "human";
          const disposition = input.disposition ?? "retain";
          const released = await arbiter.releaseTarget(descriptor, disposition);
          if (wasHuman && disposition !== "handoff") {
            if (desktopLoadState.kind === "ready") {
              await desktopLoadState.adapter.endHumanTakeover();
            } else {
              desktopEgressGate.exitSensitive("human_takeover");
            }
          }
          const threadId = input.scope?.thread.threadId;
          // Another agent's lease only matters when the release would end every agent's.
          const hasActiveDesktopLease = arbiter
            .listTargets()
            .some(
              (entry) =>
                entry.surface === "desktop" &&
                entry.owner !== null &&
                (threadId === undefined ||
                  entry.owner === "human" ||
                  entry.owner === input.sessionId),
            );
          if (
            !hasActiveDesktopLease &&
            desktopLoadState.kind === "ready" &&
            desktopLoadState.adapter.endDesktopLease !== undefined
          ) {
            try {
              await desktopLoadState.adapter.endDesktopLease("released", threadId);
            } catch {
              // Best-effort overlay teardown on release.
            }
          }
          return makeResult(
            deliveredOutcome({
              data: released,
              nativeStatus: `released_${released.effectiveDisposition}`,
            }),
          );
        }

        if (input.action === "permissions") {
          const statusInfo = await probeDesktopStatusAsync(effectiveSignal);
          return makeResult(
            deliveredOutcome({
              data: statusInfo,
              nativeStatus: statusInfo.status,
            }),
            { desktopStatus: statusInfo.status },
          );
        }

        const loaded = await loadDesktopAdapterAsync();
        if (loaded.kind !== "ready") {
          return makeResult(
            refusedOutcome(
              loaded.kind === "not_installed" ? "native_refused" : "permission_denied",
              loaded.detail,
              { nativeStatus: loaded.kind },
            ),
            { desktopStatus: loaded.kind },
          );
        }
        const adapter = loaded.adapter;

        if (input.route !== undefined) {
          const routeRefusal = adapter.guardRoute(input.route, input.targetUrl);
          if (routeRefusal !== undefined) {
            return makeResult(routeRefusal);
          }
        }

        const desktopStatusFromOutcome = (
          actionOutcome: CuaActionOutcome,
        ): DesktopAvailabilityStatus => {
          if (actionOutcome.status === "refused" && actionOutcome.refusalCode === "disconnected") {
            if (actionOutcome.nativeStatus === "not_installed") return "not_installed";
            if (actionOutcome.nativeStatus === "permission_required") return "permission_required";
            return "error";
          }
          return "ready";
        };

        if (input.action === "health") {
          try {
            const report = await adapter.healthReport(effectiveSignal);
            if (report.status === "not_installed") {
              return makeResult(
                refusedOutcome("native_refused", report.message ?? report.text, {
                  nativeStatus: "not_installed",
                  details: report,
                }),
                { desktopStatus: "not_installed" },
              );
            }
            if (report.status === "permission_required") {
              return makeResult(
                refusedOutcome("permission_denied", report.message ?? report.text, {
                  nativeStatus: "permission_required",
                  details: report,
                }),
                { desktopStatus: "permission_required" },
              );
            }
            if (report.status === "unavailable") {
              return makeResult(
                refusedOutcome("disconnected", report.message ?? report.text, {
                  nativeStatus: "unavailable",
                  details: report,
                }),
                { desktopStatus: "error" },
              );
            }
            return makeResult(deliveredOutcome({ data: report, nativeStatus: "ok" }), {
              desktopStatus: "ready",
            });
          } catch (error: unknown) {
            return makeResult(
              refusedOutcome(
                "disconnected",
                error instanceof Error ? error.message : String(error),
                { nativeStatus: "error" },
              ),
              { desktopStatus: "error" },
            );
          }
        }

        if (input.action === "list_apps") {
          const apps = await adapter.listApps(effectiveSignal);
          if (isSensitiveRefusalOutcome(apps)) {
            recordSessionSensitivePause(input.sessionId, 1, startEpoch);
          }
          return makeResult(apps, { desktopStatus: desktopStatusFromOutcome(apps) });
        }

        if (input.action === "list_windows") {
          const windows = await adapter.listWindows({ pid: input.pid, signal: effectiveSignal });
          if (windows.status === "delivered" && windows.data !== undefined) {
            for (const win of windows.data) {
              if (win.pid !== undefined) {
                cacheDesktopWindowLabel(
                  `window:${win.pid}:${win.windowId.toString()}`,
                  win.appName,
                );
              }
            }
          } else if (isSensitiveRefusalOutcome(windows)) {
            recordSessionSensitivePause(input.sessionId, 1, startEpoch);
          }
          return makeResult(windows, { desktopStatus: desktopStatusFromOutcome(windows) });
        }

        if (input.action === "observe") {
          if (input.pid !== undefined && windowIdBig !== undefined) {
            const obs = await adapter.observeWindow(input.pid, windowIdBig, {
              includeAccessibilityTree: true,
              includeScreenshot: input.includeScreenshot ?? false,
              threadId: input.scope?.thread.threadId,
              signal: effectiveSignal,
            });
            if (obs.status !== "delivered" || obs.data === undefined) {
              if (isSensitiveRefusalOutcome(obs)) {
                recordSessionSensitivePause(input.sessionId, 1, startEpoch);
              }
              return makeResult(obs, { desktopStatus: desktopStatusFromOutcome(obs) });
            }
            const trackedWin: TrackedDesktopWindow = {
              pid: input.pid,
              windowId: windowIdBig,
              targetId: obs.data.targetRef.targetId,
              ...(obs.data.appName !== undefined ? { appName: obs.data.appName } : {}),
              observationRevision: obs.data.targetRef.observationRevision,
              rootId: obs.data.rootId,
              elements: new Map(
                obs.data.elements.map((el) => [
                  el.opaqueRef,
                  {
                    ref: el.opaqueRef,
                    role: el.fingerprint.role,
                    ...(el.fingerprint.name !== undefined ? { name: el.fingerprint.name } : {}),
                    ...(el.fingerprint.enabled !== undefined
                      ? { enabled: el.fingerprint.enabled }
                      : {}),
                  },
                ]),
              ),
            };
            desktopWindows.set(resolvedTargetId, trackedWin);
            desktopWindows.set(obs.data.targetRef.targetId, trackedWin);
            cacheDesktopWindowLabel(resolvedTargetId, obs.data.appName);
            cacheDesktopWindowLabel(obs.data.targetRef.targetId, obs.data.appName);
            recordTargetTurnActivity({
              sessionId: input.sessionId,
              surface: "desktop",
              targetId: resolvedTargetId,
              preferredLabel: obs.data.appName ?? desktopWindowLabels.get(resolvedTargetId),
              observations: 1,
              targetKey,
              expectedEpoch: startEpoch,
              gates: collectEgressGates(adapter.egressGate),
            });
            const diffResult = axDiffStore.recordAndObserve(
              desktopWindowToAxSnapshot(obs.data),
              observerId,
              { forceFull: input.forceFullDiff },
            );
            return makeResult(obs, {
              desktopStatus: "ready",
              axDiff: toAxDiffSummary(diffResult),
            });
          }
          const desktopObs = await adapter.observeDesktop({ signal: effectiveSignal });
          if (desktopObs.status === "delivered") {
            recordTargetTurnActivity({
              sessionId: input.sessionId,
              surface: "desktop",
              targetId: resolvedTargetId,
              observations: 1,
              targetKey,
              expectedEpoch: startEpoch,
              gates: collectEgressGates(adapter.egressGate),
            });
          } else if (isSensitiveRefusalOutcome(desktopObs)) {
            recordSessionSensitivePause(input.sessionId, 1, startEpoch);
          }
          return makeResult(desktopObs, {
            desktopStatus: desktopStatusFromOutcome(desktopObs),
          });
        }

        // Mutating desktop actions: strictly serialized by SessionInputArbiter on (hostId, osSessionId).
        const outcome = await arbiter.execute<unknown>(
          {
            ...descriptor,
            agentSessionId: input.sessionId,
            ...(input.expectedControlGeneration !== undefined
              ? { expectedControlGeneration: input.expectedControlGeneration }
              : {}),
            signal: effectiveSignal,
          },
          async (leaseCtx): Promise<CuaActionOutcome> => {
            lastSessionByTargetKey.set(targetKey, input.sessionId);
            markSessionTouchedDesktop(input.sessionId, startEpoch);
            const trackedWin = desktopWindows.get(resolvedTargetId);
            const targetRef: CuaTargetRef = {
              surface: "desktop",
              hostId: adapter.hostId,
              targetId: trackedWin?.targetId ?? resolvedTargetId,
              controlGeneration: adapter.getControlGeneration(),
              observationRevision:
                input.expectedObservationRevision ??
                trackedWin?.observationRevision ??
                adapter.getObservationRevision(),
              ...(input.rootId !== undefined
                ? { rootId: input.rootId }
                : trackedWin !== undefined
                  ? { rootId: trackedWin.rootId }
                  : {}),
              ...(input.ref !== undefined ? { opaqueRef: input.ref } : {}),
            };
            const dispatchCtx = {
              signal: leaseCtx.signal,
              expectedControlGeneration: adapter.getControlGeneration(),
              ...(input.expectedObservationRevision !== undefined
                ? { expectedObservationRevision: input.expectedObservationRevision }
                : {}),
            };

            switch (input.action) {
              case "click": {
                if (input.x !== undefined && input.y !== undefined) {
                  return adapter.clickCoordinates(
                    targetRef,
                    { x: input.x, y: input.y },
                    dispatchCtx,
                    { unit: input.pointUnit, deliveryMode: input.deliveryMode },
                  );
                }
                if (input.ref !== undefined) {
                  return adapter.clickElement(targetRef, dispatchCtx, {
                    deliveryMode: input.deliveryMode,
                  });
                }
                return refusedOutcome(
                  "invalid_argument",
                  "cua_desktop click requires either ref or both x and y coordinates",
                );
              }
              case "type": {
                if (input.text !== undefined && input.secretRef !== undefined) {
                  return refusedOutcome(
                    "invalid_argument",
                    "Pass either text or secretRef to cua_desktop type, never both",
                  );
                }
                if (input.secretRef !== undefined) {
                  const consumed = await consumeSecretAsync(
                    input.secretRef,
                    input.projectId,
                    input.scope,
                    adapter.egressGate,
                  );
                  if (consumed.status !== "delivered" || consumed.data === undefined) {
                    return consumed;
                  }
                  const typed = await adapter.typeText(targetRef, consumed.data, dispatchCtx, {
                    isSecret: true,
                  });
                  if (typed.status !== "delivered") return typed;
                  return deliveredOutcome({
                    data: { secretFilled: true, sensitiveLocked: true },
                    nativeStatus: "secret_filled",
                  });
                }
                if (input.text === undefined) {
                  return refusedOutcome(
                    "invalid_argument",
                    "cua_desktop type requires text or secretRef",
                  );
                }
                return adapter.typeText(targetRef, input.text, dispatchCtx);
              }
              case "press": {
                if (input.key === undefined || input.key.length === 0) {
                  return refusedOutcome("invalid_argument", "cua_desktop press requires key");
                }
                if (input.deliveryMode === "foreground") {
                  return refusedOutcome(
                    "invalid_argument",
                    'cua_desktop press does not support deliveryMode="foreground" on @trycua/cua-driver@0.91.1. Use background press, cua_desktop invoke_menu, or click an element instead.',
                    { nativeCode: "foreground_press_unsupported" },
                  );
                }
                return adapter.pressKey(targetRef, input.key, dispatchCtx, input.modifiers);
              }
              case "scroll":
                return adapter.scroll(
                  targetRef,
                  {
                    deltaX: input.deltaX,
                    deltaY: input.deltaY,
                    ...(input.x !== undefined && input.y !== undefined
                      ? { point: { x: input.x, y: input.y }, unit: input.pointUnit }
                      : {}),
                  },
                  dispatchCtx,
                );
              case "launch": {
                if (
                  input.name === undefined &&
                  input.bundleId === undefined &&
                  (input.urls === undefined || input.urls.length === 0)
                ) {
                  return refusedOutcome(
                    "invalid_argument",
                    "cua_desktop launch requires name, bundleId, or urls",
                  );
                }
                return adapter.launchApp(
                  {
                    name: input.name,
                    bundleId: input.bundleId,
                    urls: input.urls,
                    args: input.args,
                    newInstance: input.newInstance,
                  },
                  dispatchCtx,
                  { deliveryMode: input.deliveryMode },
                );
              }
              case "invoke_menu": {
                if (input.path === undefined || input.path.length === 0) {
                  return refusedOutcome(
                    "invalid_argument",
                    "cua_desktop invoke_menu requires a non-empty path array",
                  );
                }
                return adapter.invokeMenu(targetRef, input.path, dispatchCtx, {
                  deliveryMode: input.deliveryMode,
                });
              }
              default:
                return refusedOutcome("invalid_argument", `Unsupported action "${input.action}"`);
            }
          },
        );

        if (
          outcome.status === "delivered" ||
          outcome.status === "partial" ||
          outcome.status === "unknown"
        ) {
          recordTargetTurnActivity({
            sessionId: input.sessionId,
            surface: "desktop",
            targetId: resolvedTargetId,
            preferredLabel:
              desktopWindows.get(resolvedTargetId)?.appName ??
              desktopWindowLabels.get(resolvedTargetId),
            actions: 1,
            targetKey,
            expectedEpoch: startEpoch,
            gates: collectEgressGates(adapter.egressGate),
          });
        } else if (isSensitiveRefusalOutcome(outcome)) {
          recordSessionSensitivePause(input.sessionId, 1, startEpoch);
        }

        return makeResult(outcome, { desktopStatus: "ready" });
      });
    },
  );

  const readChromeApprovalModeAsync = async (): Promise<CuaChromeApprovalMode> => {
    if (Option.isNone(serverSettingsOpt)) return "interactive";
    return runPromise(
      serverSettingsOpt.value.getSettings.pipe(
        Effect.map(() => "interactive" as const),
        Effect.orElseSucceed(() => "interactive" as const),
      ),
    );
  };

  const chromeAction: CuaServiceShape["chromeAction"] = Effect.fn("CuaService.chromeAction")(
    function* (input) {
      trackThreadSession(input);
      const sessionKey = input.sessionKey ?? input.sessionId;
      const hostId = input.hostId ?? defaultHostId;
      const descriptor: ArbiterTargetDescriptor = {
        surface: "chrome",
        hostId,
        targetId: sessionKey,
      };
      const targetKey = formatArbiterTargetKey(descriptor);

      return yield* Effect.promise(async () => {
        const startEpoch = getTurnEpoch(input.sessionId);
        const resolveMatchingRelay = ():
          | { readonly key: string; readonly relay: FilteredChromeRelay }
          | undefined => {
          if (input.sessionKey !== undefined) {
            const exact = chromeRelays.get(input.sessionKey);
            return exact !== undefined ? { key: input.sessionKey, relay: exact } : undefined;
          }
          const bySession = chromeRelays.get(input.sessionId);
          if (bySession !== undefined) {
            return { key: input.sessionId, relay: bySession };
          }
          const first = chromeRelays.entries().next().value;
          return first !== undefined ? { key: first[0], relay: first[1] } : undefined;
        };

        const makeResult = (outcome: CuaActionOutcome): CuaChromeActionResult => {
          const matched = resolveMatchingRelay();
          const controlGeneration =
            arbiter.getTargetState(targetKey)?.controlGeneration ??
            matched?.relay.getControlGeneration() ??
            1;
          const observationRevision = matched?.relay.getObservationRevision() ?? 0;
          const hygieneGates = collectEgressGates(
            matched?.relay.egressGate ?? getGateForTarget("chrome", targetKey),
          );
          const sanitizedOutcome = sanitizeHygieneValue(outcome, hygieneGates) as CuaActionOutcome;
          return {
            action: input.action,
            sessionKey,
            targetKey,
            controlGeneration,
            observationRevision,
            outcome: sanitizedOutcome,
            sensitiveSuppressed: isSensitiveRefusalOutcome(outcome),
            receipt: formatHygieneReceipt(
              sanitizedOutcome,
              {
                action: `cua_chrome:${input.action}`,
                surface: "chrome",
                targetId: sessionKey,
                controlGeneration,
                observationRevision,
              },
              hygieneGates,
            ),
          };
        };

        switch (input.action) {
          case "start": {
            const effectiveApprovalMode: CuaChromeApprovalMode = "interactive";

            const previous = ownedChromeServers.get(sessionKey);
            if (previous !== undefined) {
              ownedChromeServers.delete(sessionKey);
              chromeRelays.delete(sessionKey);
              await previous.server.stop().catch(() => undefined);
            }

            const gate = getGateForTarget("chrome", targetKey);
            const server = new ChromeRelayServer({
              clientId: sessionKey,
              hostId,
              allowBypassToken: false,
              egressGate: gate,
            });
            try {
              await server.start();
            } catch (error: unknown) {
              await server.stop().catch(() => undefined);
              return makeResult(
                refusedOutcome(
                  "native_refused",
                  `Failed to start ChromeRelayServer: ${error instanceof Error ? error.message : String(error)}`,
                ),
              );
            }

            const connectUrl = server.buildConnectUrl({
              clientName: input.clientName?.trim() || "KMCode",
              allowBypassToken: false,
            });

            chromeRelays.set(sessionKey, server.relay);
            ownedChromeServers.set(sessionKey, {
              sessionKey,
              sessionId: input.sessionId,
              hostId,
              targetKey,
              server,
              connectUrl,
              approvalMode: effectiveApprovalMode,
            });
            arbiter.registerTarget({
              ...descriptor,
              owner: input.sessionId,
              ownershipClass: "agent_disposable",
            });

            return makeResult(
              deliveredOutcome({
                data: {
                  sessionKey,
                  connectUrl,
                  extensionEndpoint: server.extensionEndpoint(),
                  cdpEndpoint: server.cdpEndpoint(),
                  approvalMode: effectiveApprovalMode,
                  protocolVersion: server.protocolVersion,
                  extensionId: server.extensionId,
                },
                nativeStatus: "started",
              }),
            );
          }

          case "status": {
            const configuredApprovalMode = await readChromeApprovalModeAsync();
            const sessions: Array<Record<string, unknown>> = [];
            let attachedTabCount = 0;

            for (const [key, relay] of chromeRelays.entries()) {
              const owned = ownedChromeServers.get(key);
              const sensitiveLocked = relay.egressGate.isSensitive();
              const gates = collectEgressGates(relay.egressGate);
              const rawTabs = relay.listAttachedTabs();
              attachedTabCount += rawTabs.length;
              const attachedTabs = sensitiveLocked
                ? []
                : rawTabs.map((tab) => ({
                    tabId: tab.tabId,
                    targetId: tab.targetId,
                    url: applyHygieneToString(tab.url, gates, MAX_CUA_URL_TITLE_BYTES),
                    title: applyHygieneToString(tab.title, gates, MAX_CUA_URL_TITLE_BYTES),
                  }));

              sessions.push({
                sessionKey: key,
                connected: !relay.isDisconnected(),
                approved: relay.isApproved(),
                approvalMode:
                  owned?.approvalMode ??
                  (relay.approvalMode === "token"
                    ? ("bypass_token" as const)
                    : ("interactive" as const)),
                ...(owned !== undefined
                  ? {
                      extensionEndpoint: owned.server.extensionEndpoint(),
                      cdpEndpoint: owned.server.cdpEndpoint(),
                      protocolVersion: owned.server.protocolVersion,
                      extensionId: owned.server.extensionId,
                    }
                  : {}),
                attachedTabCount: rawTabs.length,
                attachedTabs,
                sensitiveLocked,
              });
            }

            return makeResult(
              deliveredOutcome({
                data: {
                  approvalMode: configuredApprovalMode,
                  relayCount: sessions.length,
                  attachedTabCount,
                  sessions,
                },
                nativeStatus: sessions.length > 0 ? "active" : "idle",
              }),
            );
          }

          case "list_tabs": {
            const matched = resolveMatchingRelay();
            if (matched === undefined) {
              return makeResult(
                refusedOutcome(
                  "disconnected",
                  "No active Chrome relay session found; call cua_chrome action='start' first.",
                ),
              );
            }
            const egressCheck = matched.relay.egressGate.assertEgressAllowed("observe");
            if (!egressCheck.allowed) {
              if (isSensitiveRefusalOutcome(egressCheck.outcome)) {
                recordSessionSensitivePause(input.sessionId, 1, startEpoch);
              }
              return makeResult(egressCheck.outcome);
            }
            const gates = collectEgressGates(matched.relay.egressGate);
            const tabs = matched.relay.listAttachedTabs().map((tab) => ({
              tabId: tab.tabId,
              targetId: tab.targetId,
              url: applyHygieneToString(tab.url, gates, MAX_CUA_URL_TITLE_BYTES),
              title: applyHygieneToString(tab.title, gates, MAX_CUA_URL_TITLE_BYTES),
            }));
            recordTargetTurnActivity({
              sessionId: input.sessionId,
              surface: "chrome",
              targetId: matched.key,
              preferredLabel: "Chrome",
              observations: 1,
              targetKey,
              expectedEpoch: startEpoch,
              gates,
            });
            return makeResult(
              deliveredOutcome({
                data: {
                  sessionKey: matched.key,
                  tabs,
                  count: tabs.length,
                },
                nativeStatus: "ok",
              }),
            );
          }

          case "takeover": {
            const takeover = arbiter.takeHumanControl(descriptor);
            const matched = resolveMatchingRelay();
            if (matched !== undefined) {
              matched.relay.beginHumanTakeover({ sensitive: input.sensitive });
            }
            const gate = matched?.relay.egressGate ?? getGateForTarget("chrome", targetKey);
            if (input.sensitive === true) {
              gate.enterSensitive("human_takeover");
            }
            recordSessionHumanTakeover(input.sessionId, {
              sensitive: input.sensitive,
              expectedEpoch: startEpoch,
            });
            return makeResult(
              deliveredOutcome({
                data: {
                  ...takeover,
                  sensitiveLocked: gate.isSensitive(),
                },
                nativeStatus: "human_takeover",
              }),
            );
          }

          case "release": {
            const wasHuman = arbiter.getTargetState(targetKey)?.owner === "human";
            const disposition = input.disposition ?? "retain";
            const released = await arbiter.releaseTarget(descriptor, disposition);
            const matched = resolveMatchingRelay();
            if (wasHuman && disposition !== "handoff") {
              matched?.relay.endHumanTakeover();
              getGateForTarget("chrome", targetKey).exitSensitive("human_takeover");
            }
            return makeResult(
              deliveredOutcome({
                data: released,
                nativeStatus: `released_${released.effectiveDisposition}`,
              }),
            );
          }

          case "stop": {
            const owned = ownedChromeServers.get(sessionKey);
            const hadRelay = chromeRelays.has(sessionKey);
            if (owned !== undefined) {
              ownedChromeServers.delete(sessionKey);
              await owned.server.stop().catch(() => undefined);
            }
            chromeRelays.delete(sessionKey);
            targetEgressGates.delete(targetKey);
            const released = await arbiter.releaseTarget(descriptor, input.disposition ?? "close");
            const stopped = owned !== undefined || hadRelay;
            return makeResult(
              deliveredOutcome({
                data: {
                  stopped,
                  sessionKey,
                  released,
                },
                nativeStatus: stopped ? "stopped" : "already_stopped",
              }),
            );
          }
        }
      });
    },
  );

  const takeHumanControl: CuaServiceShape["takeHumanControl"] = Effect.fn(
    "CuaService.takeHumanControl",
  )(function* (target, opts) {
    const targetKey = formatArbiterTargetKey(target);
    const previousOwner = arbiter.getTargetState(targetKey)?.owner;
    const affectedSessionId =
      opts?.sessionId ??
      (typeof previousOwner === "string" && previousOwner !== "human"
        ? previousOwner
        : lastSessionByTargetKey.get(targetKey));

    const takeover = arbiter.takeHumanControl(target);
    if (affectedSessionId !== undefined) {
      recordSessionHumanTakeover(affectedSessionId, { sensitive: opts?.sensitive });
    }
    const gate = getGateForTarget(target.surface, takeover.targetKey);
    if (target.surface === "desktop" && desktopLoadState.kind === "ready") {
      const adapter = desktopLoadState.adapter;
      yield* Effect.promise(() =>
        Promise.resolve(adapter.beginHumanTakeover({ sensitive: opts?.sensitive })),
      );
    } else if (target.surface === "chrome") {
      const relay = chromeRelays.get(target.targetId);
      relay?.beginHumanTakeover({ sensitive: opts?.sensitive });
      if (opts?.sensitive === true) {
        gate.enterSensitive("human_takeover");
      }
    } else if (opts?.sensitive === true) {
      gate.enterSensitive("human_takeover");
    }
    return {
      ...takeover,
      sensitiveLocked:
        gate.isSensitive() ||
        (target.surface === "chrome" &&
          (chromeRelays.get(target.targetId)?.egressGate.isSensitive() ?? false)),
    };
  });

  const releaseTarget: CuaServiceShape["releaseTarget"] = Effect.fn("CuaService.releaseTarget")(
    function* (target, disposition) {
      const targetKey = formatArbiterTargetKey(target);
      const wasHuman = arbiter.getTargetState(targetKey)?.owner === "human";
      const released = yield* Effect.promise(() => arbiter.releaseTarget(target, disposition));
      if (wasHuman && disposition !== "handoff") {
        if (target.surface === "desktop" && desktopLoadState.kind === "ready") {
          const adapter = desktopLoadState.adapter;
          yield* Effect.promise(() => Promise.resolve(adapter.endHumanTakeover()));
        } else if (target.surface === "chrome") {
          chromeRelays.get(target.targetId)?.endHumanTakeover();
          getGateForTarget(target.surface, targetKey).exitSensitive("human_takeover");
        } else {
          getGateForTarget(target.surface, targetKey).exitSensitive("human_takeover");
        }
      }
      if (
        target.surface === "desktop" &&
        desktopLoadState.kind === "ready" &&
        desktopLoadState.adapter.endDesktopLease !== undefined &&
        !arbiter.listTargets().some((entry) => entry.surface === "desktop" && entry.owner !== null)
      ) {
        const endDesktopLease = desktopLoadState.adapter.endDesktopLease;
        yield* Effect.promise(() => endDesktopLease("released").catch(() => undefined));
      }
      return released;
    },
  );

  const onUserMessage: CuaServiceShape["onUserMessage"] = Effect.fn("CuaService.onUserMessage")(
    function* (sentAtMs) {
      if (desktopLoadState.kind !== "ready") return;
      const { adapter } = desktopLoadState;
      yield* Effect.promise(async () => adapter.endUserStop?.(sentAtMs));
    },
  );

  const finalizeSessionTurnAsync = async (
    sessionId: string,
    reason: "turn_ended" | "run_cancelled",
  ): Promise<CuaSessionCleanupReport> => {
    const threadId = threadBySession.get(sessionId);
    threadBySession.delete(sessionId);
    pruneSessionFromThreadTracking(sessionId);
    pruneLastSessionTargets(sessionId);
    await stopOwnedChromeServersForSession(sessionId);
    const baseReport =
      reason === "turn_ended"
        ? await arbiter.onTurnEnded(sessionId)
        : await arbiter.onRunCancelled(sessionId);

    const { summary, touchedDesktop } = consumeSessionTurnActivity(sessionId);
    if (summary !== undefined) {
      storeLastTurnReceipt(sessionId, summary);
    } else {
      lastTurnReceipts.delete(sessionId);
    }

    const releasedDesktopTarget =
      baseReport.closedTargetKeys.some((key) => key.startsWith("desktop:")) ||
      baseReport.retainedTargetKeys.some((key) => key.startsWith("desktop:"));

    if (
      (touchedDesktop || releasedDesktopTarget) &&
      desktopLoadState.kind === "ready" &&
      desktopLoadState.adapter.endDesktopLease !== undefined
    ) {
      try {
        await desktopLoadState.adapter.endDesktopLease(reason, threadId);
      } catch {
        // Desktop lease teardown is best-effort and must never fail turn cleanup.
      }
    }

    const enrichedReport: CuaSessionCleanupReport =
      summary !== undefined
        ? {
            ...baseReport,
            turnActivity: summary,
            turnReceipt: summary.receipt,
          }
        : baseReport;

    options?.onTurnCleanup?.(enrichedReport);
    return enrichedReport;
  };

  const onTurnEnded: CuaServiceShape["onTurnEnded"] = Effect.fn("CuaService.onTurnEnded")(
    (sessionId) => Effect.promise(() => finalizeSessionTurnAsync(sessionId, "turn_ended")),
  );

  const onRunCancelled: CuaServiceShape["onRunCancelled"] = Effect.fn("CuaService.onRunCancelled")(
    (sessionId) => Effect.promise(() => finalizeSessionTurnAsync(sessionId, "run_cancelled")),
  );

  const getLastTurnReceipt: CuaServiceShape["getLastTurnReceipt"] = Effect.fn(
    "CuaService.getLastTurnReceipt",
  )((sessionId) => Effect.sync(() => getStoredLastTurnReceipt(sessionId)));

  const registerChromeRelay: CuaServiceShape["registerChromeRelay"] = Effect.fn(
    "CuaService.registerChromeRelay",
  )((sessionKey, relay) =>
    Effect.sync(() => {
      chromeRelays.set(sessionKey, relay);
    }),
  );

  const unregisterChromeRelay: CuaServiceShape["unregisterChromeRelay"] = Effect.fn(
    "CuaService.unregisterChromeRelay",
  )((sessionKey) =>
    Effect.sync(() => {
      chromeRelays.delete(sessionKey);
    }),
  );

  const observeAxDiff: CuaServiceShape["observeAxDiff"] = Effect.fn("CuaService.observeAxDiff")(
    (snapshot, observerId, opts) =>
      Effect.sync(() => axDiffStore.recordAndObserve(snapshot, observerId, opts)),
  );

  const enterSensitive: CuaServiceShape["enterSensitive"] = Effect.fn("CuaService.enterSensitive")(
    function* (reason, targetKey, sessionId) {
      if (sessionId !== undefined) {
        recordSessionSensitivePause(sessionId);
      } else if (targetKey !== undefined) {
        const owner = arbiter.getTargetState(targetKey)?.owner;
        const affected =
          typeof owner === "string" && owner !== "human"
            ? owner
            : lastSessionByTargetKey.get(targetKey);
        if (affected !== undefined) {
          recordSessionSensitivePause(affected);
        }
      } else {
        for (const activeSessionId of turnActivityBySession.keys()) {
          recordSessionSensitivePause(activeSessionId);
        }
      }

      if (targetKey !== undefined) {
        let gate = targetEgressGates.get(targetKey);
        if (gate === undefined) {
          gate = new CuaEgressGate();
          targetEgressGates.set(targetKey, gate);
        }
        gate.enterSensitive(reason);
        return;
      }
      desktopEgressGate.enterSensitive(reason);
      if (desktopLoadState.kind === "ready") {
        const adapter = desktopLoadState.adapter;
        adapter.egressGate.enterSensitive(reason);
        if (adapter.setSensitiveLock !== undefined) {
          const setLock = adapter.setSensitiveLock;
          yield* Effect.promise(() => setLock(reason));
        }
      }
    },
  );

  const exitSensitive: CuaServiceShape["exitSensitive"] = Effect.fn("CuaService.exitSensitive")(
    function* (reason, targetKey) {
      if (targetKey !== undefined) {
        targetEgressGates.get(targetKey)?.exitSensitive(reason);
        return;
      }
      desktopEgressGate.exitSensitive(reason);
      if (desktopLoadState.kind === "ready") {
        const adapter = desktopLoadState.adapter;
        adapter.egressGate.exitSensitive(reason);
        if (adapter.clearSensitiveLock !== undefined) {
          const clearLock = adapter.clearSensitiveLock;
          yield* Effect.promise(() => clearLock(reason));
        }
      }
    },
  );

  if (Option.isSome(scopeOpt)) {
    yield* Scope.addFinalizer(
      scopeOpt.value,
      Effect.promise(() => stopAllOwnedChromeServers()),
    );
    if (Option.isSome(previewAgentActivityOpt)) {
      const subscription = yield* previewAgentActivityOpt.value.changes.pipe(
        Effect.provideService(Scope.Scope, scopeOpt.value),
      );
      yield* Stream.fromSubscription(subscription).pipe(
        Stream.runForEach((change) => {
          if (change.active) return Effect.void;
          const sessions = threadSessions.get(change.threadId);
          if (sessions === undefined || sessions.size === 0) return Effect.void;
          const sessionIds = [...sessions];
          threadSessions.delete(change.threadId);
          return Effect.forEach(sessionIds, (sessionId) => onTurnEnded(sessionId), {
            discard: true,
          }).pipe(Effect.ignoreCause({ log: true }));
        }),
        Effect.forkIn(scopeOpt.value),
      );
    }
  }

  return CuaService.of({
    status,
    runBatch,
    desktopAction,
    chromeAction,
    getDocs,
    takeHumanControl,
    releaseTarget,
    onUserMessage,
    onTurnEnded,
    onRunCancelled,
    getLastTurnReceipt,
    registerChromeRelay,
    unregisterChromeRelay,
    observeAxDiff,
    enterSensitive,
    exitSensitive,
  });
});

export const layer = Layer.effect(CuaService, makeCuaService());

export const layerCustom = (options: MakeCuaServiceOptions) =>
  Layer.effect(CuaService, makeCuaService(options));
