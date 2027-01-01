/**
 * Frozen 5-Rule Stage 1 Adapter-Edge Contract for KM-CUA.
 * Enforces identity, 4-state outcomes, abort/takeover, egress locking, and bounds without a shared runtime broker.
 */

export type CuaSurface = "browser" | "chrome" | "desktop" | "mobile";

export interface ElementFingerprint {
  readonly role: string;
  readonly name?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly automationId?: string | undefined;
}

export interface CuaTargetRef {
  readonly surface: CuaSurface;
  readonly hostId: string;
  readonly targetId: string;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly rootId?: string | undefined;
  readonly opaqueRef?: string | undefined;
  readonly fingerprint?: ElementFingerprint | undefined;
}

export interface CuaElementRef extends CuaTargetRef {
  readonly opaqueRef: string;
}

export interface CurrentTargetState {
  readonly surface: CuaSurface;
  readonly hostId: string;
  readonly targetId: string;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly rootId?: string | undefined;
  readonly opaqueRef?: string | undefined;
  readonly fingerprint?: ElementFingerprint | undefined;
}

// Strips Unicode bidirectional marks (such as macOS Calculator U+200E LRM) and
// zero-width formatting characters before NFKC normalization and whitespace folding.
const INVISIBLE_FORMAT_MARKS = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;

export function normalizeElementName(value: string): string {
  return value.replace(INVISIBLE_FORMAT_MARKS, "").normalize("NFKC").replace(/\s+/g, " ").trim();
}

export function normalizeElementRole(role: string): string {
  return normalizeElementName(role).toLowerCase();
}

export type CuaRefusalCode =
  | "approval_required"
  | "background_unavailable"
  | "blocked_origin"
  | "buffer_exceeds_policy"
  | "cancelled"
  | "disconnected"
  | "egress_blocked_secret_taint"
  | "egress_blocked_sensitive"
  | "fingerprint_mismatch"
  | "forbidden_route"
  | "invalid_argument"
  | "missing_coordinate_frame"
  | "native_refused"
  | "out_of_bounds"
  | "payment_canceled"
  | "payment_denied"
  | "payment_expired"
  | "payment_failed"
  | "payment_requires_new_request"
  | "permission_denied"
  | "profile_scope_blocked"
  | "stale_control_generation"
  | "stale_observation_revision"
  | "stale_root_id"
  | "target_mismatch"
  | "target_not_found"
  | "unshared_tab";

export type CuaUnknownReason =
  | "aborted_in_flight"
  | "driver_error"
  | "payment_outcome_ambiguous"
  | "suspected_noop"
  | "takeover_in_flight"
  | "unverifiable";

export interface CuaDeliveredOutcome<TData = unknown> {
  readonly status: "delivered";
  readonly nativeStatus?: string | undefined;
  readonly nativeCode?: string | undefined;
  readonly message?: string | undefined;
  readonly data?: TData | undefined;
}

export interface CuaPartialOutcome<TData = unknown> {
  readonly status: "partial";
  readonly message: string;
  readonly retryable: false;
  readonly nativeStatus?: string | undefined;
  readonly nativeCode?: string | undefined;
  readonly data?: TData | undefined;
}

export interface CuaRefusedOutcome {
  readonly status: "refused";
  readonly refusalCode: CuaRefusalCode;
  readonly message: string;
  readonly retryable: false;
  readonly nativeStatus?: string | undefined;
  readonly nativeCode?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export interface CuaUnknownOutcome {
  readonly status: "unknown";
  readonly reason: CuaUnknownReason;
  readonly message: string;
  readonly prohibitAutoRetry: true;
  readonly nativeStatus?: string | undefined;
  readonly nativeCode?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export type CuaActionOutcome<TData = unknown> =
  | CuaDeliveredOutcome<TData>
  | CuaPartialOutcome<TData>
  | CuaRefusedOutcome
  | CuaUnknownOutcome;

export function deliveredOutcome<TData = unknown>(options?: {
  readonly data?: TData | undefined;
  readonly message?: string | undefined;
  readonly nativeStatus?: string | undefined;
  readonly nativeCode?: string | undefined;
}): CuaDeliveredOutcome<TData> {
  return {
    status: "delivered",
    ...(options?.data !== undefined ? { data: options.data } : {}),
    ...(options?.message !== undefined ? { message: options.message } : {}),
    ...(options?.nativeStatus !== undefined ? { nativeStatus: options.nativeStatus } : {}),
    ...(options?.nativeCode !== undefined ? { nativeCode: options.nativeCode } : {}),
  };
}

export function partialOutcome<TData = unknown>(
  message: string,
  options?: {
    readonly data?: TData | undefined;
    readonly nativeStatus?: string | undefined;
    readonly nativeCode?: string | undefined;
  },
): CuaPartialOutcome<TData> {
  return {
    status: "partial",
    message,
    retryable: false,
    ...(options?.data !== undefined ? { data: options.data } : {}),
    ...(options?.nativeStatus !== undefined ? { nativeStatus: options.nativeStatus } : {}),
    ...(options?.nativeCode !== undefined ? { nativeCode: options.nativeCode } : {}),
  };
}

export function refusedOutcome(
  refusalCode: CuaRefusalCode,
  message: string,
  options?: {
    readonly nativeStatus?: string | undefined;
    readonly nativeCode?: string | undefined;
    readonly details?: Readonly<Record<string, unknown>> | undefined;
  },
): CuaRefusedOutcome {
  return {
    status: "refused",
    refusalCode,
    message,
    retryable: false,
    ...(options?.nativeStatus !== undefined ? { nativeStatus: options.nativeStatus } : {}),
    ...(options?.nativeCode !== undefined ? { nativeCode: options.nativeCode } : {}),
    ...(options?.details !== undefined ? { details: options.details } : {}),
  };
}

export function unknownOutcome(
  reason: CuaUnknownReason,
  message: string,
  options?: {
    readonly nativeStatus?: string | undefined;
    readonly nativeCode?: string | undefined;
    readonly details?: Readonly<Record<string, unknown>> | undefined;
  },
): CuaUnknownOutcome {
  return {
    status: "unknown",
    reason,
    message,
    prohibitAutoRetry: true,
    ...(options?.nativeStatus !== undefined ? { nativeStatus: options.nativeStatus } : {}),
    ...(options?.nativeCode !== undefined ? { nativeCode: options.nativeCode } : {}),
    ...(options?.details !== undefined ? { details: options.details } : {}),
  };
}

export function isDelivered<TData>(
  outcome: CuaActionOutcome<TData>,
): outcome is CuaDeliveredOutcome<TData> {
  return outcome.status === "delivered";
}

export function isPartial<TData>(
  outcome: CuaActionOutcome<TData>,
): outcome is CuaPartialOutcome<TData> {
  return outcome.status === "partial";
}

export function isRefused<TData>(outcome: CuaActionOutcome<TData>): outcome is CuaRefusedOutcome {
  return outcome.status === "refused";
}

export function isUnknown<TData>(outcome: CuaActionOutcome<TData>): outcome is CuaUnknownOutcome {
  return outcome.status === "unknown";
}

export type TargetRefValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly outcome: CuaRefusedOutcome };

export function validateTargetRef(
  ref: CuaTargetRef,
  current: CurrentTargetState,
): TargetRefValidationResult {
  if (
    ref.surface !== current.surface ||
    ref.hostId !== current.hostId ||
    ref.targetId !== current.targetId
  ) {
    return {
      ok: false,
      outcome: refusedOutcome(
        "target_mismatch",
        `Target mismatch: expected ${ref.surface}:${ref.hostId}:${ref.targetId}, observed ${current.surface}:${current.hostId}:${current.targetId}`,
        {
          details: {
            expected: { surface: ref.surface, hostId: ref.hostId, targetId: ref.targetId },
            observed: {
              surface: current.surface,
              hostId: current.hostId,
              targetId: current.targetId,
            },
          },
        },
      ),
    };
  }

  if (ref.controlGeneration !== current.controlGeneration) {
    return {
      ok: false,
      outcome: refusedOutcome(
        "stale_control_generation",
        `Stale control generation: expected ${ref.controlGeneration}, observed ${current.controlGeneration}`,
        {
          details: {
            expectedControlGeneration: ref.controlGeneration,
            observedControlGeneration: current.controlGeneration,
          },
        },
      ),
    };
  }

  if (ref.observationRevision !== current.observationRevision) {
    return {
      ok: false,
      outcome: refusedOutcome(
        "stale_observation_revision",
        `Stale observation revision: expected ${ref.observationRevision}, observed ${current.observationRevision}`,
        {
          details: {
            expectedObservationRevision: ref.observationRevision,
            observedObservationRevision: current.observationRevision,
          },
        },
      ),
    };
  }

  if (ref.rootId !== undefined && ref.rootId !== current.rootId) {
    return {
      ok: false,
      outcome: refusedOutcome(
        "stale_root_id",
        `Target rootId changed: expected "${ref.rootId}", observed "${current.rootId ?? ""}"`,
        {
          details: {
            expectedRootId: ref.rootId,
            observedRootId: current.rootId ?? null,
          },
        },
      ),
    };
  }

  if (ref.opaqueRef !== undefined && current.opaqueRef !== undefined) {
    if (ref.opaqueRef !== current.opaqueRef) {
      return {
        ok: false,
        outcome: refusedOutcome(
          "target_mismatch",
          `Element ref mismatch: expected "${ref.opaqueRef}", observed "${current.opaqueRef}"`,
          {
            details: {
              expectedOpaqueRef: ref.opaqueRef,
              observedOpaqueRef: current.opaqueRef,
            },
          },
        ),
      };
    }
  }

  if (ref.fingerprint !== undefined) {
    const observed = current.fingerprint;
    if (observed === undefined) {
      return {
        ok: false,
        outcome: refusedOutcome(
          "fingerprint_mismatch",
          "Target element fingerprint is no longer observable",
          {
            details: {
              expectedFingerprint: ref.fingerprint,
              observedFingerprint: null,
            },
          },
        ),
      };
    }

    const expectedRole = normalizeElementRole(ref.fingerprint.role);
    const observedRole = normalizeElementRole(observed.role);
    if (expectedRole !== observedRole) {
      return {
        ok: false,
        outcome: refusedOutcome(
          "fingerprint_mismatch",
          `Element role mismatch: expected "${expectedRole}", observed "${observedRole}"`,
          {
            details: { expectedRole, observedRole },
          },
        ),
      };
    }

    if (ref.fingerprint.name !== undefined) {
      const expectedName = normalizeElementName(ref.fingerprint.name);
      const observedName = observed.name !== undefined ? normalizeElementName(observed.name) : "";
      if (expectedName !== observedName) {
        return {
          ok: false,
          outcome: refusedOutcome(
            "fingerprint_mismatch",
            `Element name mismatch: expected "${expectedName}", observed "${observedName}"`,
            {
              details: { expectedName, observedName },
            },
          ),
        };
      }
    }

    if (
      ref.fingerprint.enabled !== undefined &&
      observed.enabled !== undefined &&
      ref.fingerprint.enabled !== observed.enabled
    ) {
      return {
        ok: false,
        outcome: refusedOutcome(
          "fingerprint_mismatch",
          `Element enabled state mismatch: expected ${String(ref.fingerprint.enabled)}, observed ${String(observed.enabled)}`,
          {
            details: {
              expectedEnabled: ref.fingerprint.enabled,
              observedEnabled: observed.enabled,
            },
          },
        ),
      };
    }

    if (
      ref.fingerprint.automationId !== undefined &&
      observed.automationId !== undefined &&
      ref.fingerprint.automationId !== observed.automationId
    ) {
      return {
        ok: false,
        outcome: refusedOutcome(
          "fingerprint_mismatch",
          `Element automationId mismatch: expected "${ref.fingerprint.automationId}", observed "${observed.automationId}"`,
          {
            details: {
              expectedAutomationId: ref.fingerprint.automationId,
              observedAutomationId: observed.automationId,
            },
          },
        ),
      };
    }
  }

  return { ok: true };
}

export interface CuaDispatchContext {
  readonly signal?: AbortSignal | undefined;
  readonly expectedControlGeneration: number;
  readonly expectedObservationRevision?: number | undefined;
}

export function checkPreDispatch(
  ctx: CuaDispatchContext,
  currentControlGeneration: number,
  currentObservationRevision?: number,
): CuaRefusedOutcome | undefined {
  if (ctx.signal?.aborted) {
    return refusedOutcome("cancelled", "Action cancelled before dispatch", {
      details: { phase: "pre_dispatch" },
    });
  }

  if (ctx.expectedControlGeneration !== currentControlGeneration) {
    return refusedOutcome(
      "stale_control_generation",
      `Action rejected before dispatch: expected control generation ${ctx.expectedControlGeneration}, observed ${currentControlGeneration}`,
      {
        details: {
          phase: "pre_dispatch",
          expectedControlGeneration: ctx.expectedControlGeneration,
          observedControlGeneration: currentControlGeneration,
        },
      },
    );
  }

  if (
    ctx.expectedObservationRevision !== undefined &&
    currentObservationRevision !== undefined &&
    ctx.expectedObservationRevision !== currentObservationRevision
  ) {
    return refusedOutcome(
      "stale_observation_revision",
      `Action rejected before dispatch: expected observation revision ${ctx.expectedObservationRevision}, observed ${currentObservationRevision}`,
      {
        details: {
          phase: "pre_dispatch",
          expectedObservationRevision: ctx.expectedObservationRevision,
          observedObservationRevision: currentObservationRevision,
        },
      },
    );
  }

  return undefined;
}

export function classifyPostDispatchAbort(
  reason?: unknown,
  nativeCode?: string,
): CuaUnknownOutcome {
  const reasonText =
    reason instanceof Error
      ? reason.message
      : typeof reason === "string" && reason.length > 0
        ? reason
        : "AbortSignal triggered after dispatch";
  return unknownOutcome("aborted_in_flight", `Action aborted in flight: ${reasonText}`, {
    nativeStatus: "aborted_in_flight",
    ...(nativeCode !== undefined ? { nativeCode } : {}),
  });
}

function formatDriverDispatchError(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error);
  if (typeof error === "object" && error !== null && "inner" in error) {
    const inner = (error as { readonly inner?: unknown }).inner;
    if (typeof inner === "object" && inner !== null) {
      const rec = inner as Record<string, unknown>;
      const innerMsg = typeof rec["message"] === "string" ? rec["message"].trim() : "";
      const innerCode = typeof rec["errorCode"] === "string" ? rec["errorCode"].trim() : "";
      if (innerMsg.length > 0) {
        return innerCode.length > 0
          ? `${base} (${innerCode}): ${innerMsg}`
          : `${base}: ${innerMsg}`;
      }
      if (innerCode.length > 0) {
        return `${base} (${innerCode})`;
      }
    }
  }
  return base;
}

export async function dispatchWithAbortGuard<TData>(
  ctx: CuaDispatchContext,
  getCurrentState: () => {
    readonly controlGeneration: number;
    readonly observationRevision?: number | undefined;
  },
  execute: () => Promise<CuaActionOutcome<TData>>,
): Promise<CuaActionOutcome<TData>> {
  const before = getCurrentState();
  const preRefusal = checkPreDispatch(ctx, before.controlGeneration, before.observationRevision);
  if (preRefusal !== undefined) {
    return preRefusal;
  }

  const signal = ctx.signal;
  let onAbort: (() => void) | undefined;

  const executionPromise: Promise<CuaActionOutcome<TData>> = execute().catch((error: unknown) => {
    if (signal?.aborted) {
      return classifyPostDispatchAbort(signal.reason ?? error);
    }
    const message = formatDriverDispatchError(error);
    return unknownOutcome("driver_error", `Action failed after dispatch: ${message}`, {
      nativeStatus: "error",
    });
  });

  let outcome: CuaActionOutcome<TData>;
  if (signal === undefined) {
    outcome = await executionPromise;
  } else {
    const abortPromise = new Promise<CuaUnknownOutcome>((resolve) => {
      onAbort = () => {
        resolve(classifyPostDispatchAbort(signal.reason));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });

    try {
      outcome = await Promise.race([executionPromise, abortPromise]);
    } finally {
      if (onAbort !== undefined) {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }

  if (outcome.status === "refused" || outcome.status === "unknown") {
    return outcome;
  }

  const after = getCurrentState();
  if (after.controlGeneration !== ctx.expectedControlGeneration) {
    return unknownOutcome(
      "takeover_in_flight",
      `Control generation changed during in-flight action (${ctx.expectedControlGeneration} -> ${after.controlGeneration}); outcome cannot be assumed safe to retry`,
      {
        nativeStatus: outcome.nativeStatus,
        nativeCode: outcome.nativeCode,
        details: {
          expectedControlGeneration: ctx.expectedControlGeneration,
          observedControlGeneration: after.controlGeneration,
        },
      },
    );
  }

  return outcome;
}

/**
 * Canonical 12 Stripe Link / Onelink origins blocked from agent control across all surfaces.
 * Excludes `statics.link.com` (subresource CDN) and merchant Stripe Checkout origins.
 */
export const LINK_BLOCKED_ORIGINS = [
  "https://app.link.com",
  "https://login.link.com",
  "https://link.com",
  "https://www.link.com",
  "https://auth.link.com",
  "https://checkout.link.com",
  "https://checkout-tree.link.com",
  "https://api.link.com",
  "https://crypto.link.com",
  "https://app.onelink.com",
  "https://onelink.com",
  "https://www.onelink.com",
] as const;

const LINK_BLOCKED_HOST_SET: ReadonlySet<string> = new Set(
  LINK_BLOCKED_ORIGINS.map((origin) => new URL(origin).hostname.toLowerCase()),
);

const LINK_FAMILY_HOST_PATTERN = /(?:^|\.)(?:link|onelink)\.com$/u;

export interface BlockedUrlOptions {
  /**
   * True for subresource loads (`script`, `style`, `image`), where
   * `statics.link.com` remains permitted so merchant Stripe Elements JS stays intact.
   * Top-level navigations (`subresource: false`) block all `*.link.com` / `*.onelink.com` hosts.
   */
  readonly subresource?: boolean | undefined;
}

function extractNormalizedHostname(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    if (/^[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#]|$)/iu.test(trimmed)) {
      try {
        parsed = new URL(`https://${trimmed}`);
      } catch {
        return undefined;
      }
    } else {
      return undefined;
    }
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }

  return parsed.hostname.toLowerCase().replace(/\.+$/u, "");
}

export function isBlockedApprovalUrl(url: string, options?: BlockedUrlOptions): boolean {
  const hostname = extractNormalizedHostname(url);
  if (hostname === undefined) {
    return false;
  }

  if (hostname === "statics.link.com") {
    return options?.subresource !== true;
  }

  if (LINK_BLOCKED_HOST_SET.has(hostname)) {
    return true;
  }

  if (hostname === "verify.stripe.com") {
    return true;
  }

  return LINK_FAMILY_HOST_PATTERN.test(hostname);
}

export type CuaEgressChannel =
  | "ax"
  | "dom"
  | "evaluate"
  | "observe"
  | "recording"
  | "screenshot"
  | "snapshot"
  | "tool_result";

export type EgressCheckResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly outcome: CuaRefusedOutcome };

export interface EgressStateSnapshot {
  readonly sensitiveReasons: ReadonlyArray<string>;
  readonly secretTainted: boolean;
  readonly taintedOrigin?: string | undefined;
  readonly recordingSuppressed: boolean;
}

const DEFAULT_SENSITIVE_PATTERNS: ReadonlyArray<RegExp> = [
  // Formatted or raw 15-19 digit card numbers (Visa/MC/Amex/Discover/test PANs).
  /\b(?:3[47]\d{2}|4\d{3}|5[1-5]\d{2}|6(?:011|5\d{2}))(?:[ -]?\d{4}){2,3}(?:[ -]?\d{1,4})?\b/gu,
  // Stripe Link Pay Tokens and Shared Payment Tokens.
  /\b(?:lpt|spt)_[A-Za-z0-9_-]{8,}\b/gu,
  // Link / Stripe secret API tokens.
  /\b(?:lwlsk|sk_live|sk_test|rk_live|rk_test)_[A-Za-z0-9_-]{8,}\b/gu,
  // Explicit CVC / CVV / OTP labeled values.
  /\b(cvc|cvv|security\s*code|one[- ]time[- ]code|otp)\s*[:=]\s*["']?(\d{3,8})["']?/giu,
];

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Engine-local egress choke point (Stage 1 Rule 4).
 *
 * Each adapter owns its own `CuaEgressGate` instance. During sensitive intervals
 * every observation, evaluation, snapshot, screenshot, recording frame, and
 * tool-result egress path fails closed.
 */
export class CuaEgressGate {
  private readonly sensitiveReasons = new Set<string>();
  private readonly registeredSecrets = new Set<string>();
  private readonly listeners = new Set<(state: EgressStateSnapshot) => void>();
  private secretTainted = false;
  private taintedOrigin: string | undefined;

  enterSensitive(reason = "sensitive_interval"): void {
    const normalized = reason.trim() || "sensitive_interval";
    this.sensitiveReasons.add(normalized);
    this.notify();
  }

  exitSensitive(reason?: string): void {
    if (reason === undefined) {
      this.sensitiveReasons.clear();
    } else {
      this.sensitiveReasons.delete(reason.trim() || "sensitive_interval");
    }
    this.notify();
  }

  markSecretTaint(secrets?: ReadonlyArray<string>, origin?: string): void {
    this.secretTainted = true;
    if (origin !== undefined) {
      this.taintedOrigin = origin;
    }
    if (secrets !== undefined) {
      for (const secret of secrets) {
        if (secret.length >= 3) {
          this.registeredSecrets.add(secret);
        }
      }
    }
    this.notify();
  }

  clearOnNavigation(newOrigin?: string): void {
    if (
      newOrigin !== undefined &&
      this.taintedOrigin !== undefined &&
      newOrigin === this.taintedOrigin
    ) {
      return;
    }
    this.secretTainted = false;
    this.taintedOrigin = undefined;
    this.registeredSecrets.clear();
    this.notify();
  }

  isSensitive(): boolean {
    return this.sensitiveReasons.size > 0;
  }

  isSecretTainted(): boolean {
    return this.secretTainted;
  }

  shouldSuppressRecording(): boolean {
    return this.isSensitive();
  }

  getState(): EgressStateSnapshot {
    return {
      sensitiveReasons: [...this.sensitiveReasons],
      secretTainted: this.secretTainted,
      ...(this.taintedOrigin !== undefined ? { taintedOrigin: this.taintedOrigin } : {}),
      recordingSuppressed: this.shouldSuppressRecording(),
    };
  }

  onStateChange(listener: (state: EgressStateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  assertEgressAllowed(channel: CuaEgressChannel): EgressCheckResult {
    if (this.isSensitive()) {
      return {
        allowed: false,
        outcome: refusedOutcome(
          "egress_blocked_sensitive",
          `Egress blocked on channel "${channel}" during active sensitive interval`,
          {
            details: {
              channel,
              sensitiveReasons: [...this.sensitiveReasons],
            },
          },
        ),
      };
    }

    if (this.secretTainted && channel === "evaluate") {
      return {
        allowed: false,
        outcome: refusedOutcome(
          "egress_blocked_secret_taint",
          `Egress blocked on channel "${channel}" while surface is secret-tainted; navigate to a clean origin first`,
          {
            details: {
              channel,
              taintedOrigin: this.taintedOrigin ?? null,
            },
          },
        ),
      };
    }

    return { allowed: true };
  }

  redactText(text: string): string {
    if (text.length === 0) return text;
    let output = text;

    if (this.registeredSecrets.size > 0) {
      const sortedSecrets = [...this.registeredSecrets].sort((a, b) => b.length - a.length);
      for (const secret of sortedSecrets) {
        output = output.replace(new RegExp(escapeRegExp(secret), "gu"), "[REDACTED]");
      }
    }

    for (const pattern of DEFAULT_SENSITIVE_PATTERNS) {
      output = output.replace(pattern, (match, label?: string) => {
        if (typeof label === "string" && label.length > 0 && /[:=]/u.test(match)) {
          return `${label}: [REDACTED]`;
        }
        return "[REDACTED]";
      });
    }

    return output;
  }

  private notify(): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}

export type CuaCoordinateUnit = "logical" | "pixel";

export interface CuaCoordinateSpace {
  readonly imageId: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly logicalOriginX: number;
  readonly logicalOriginY: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly scale: number;
  readonly scrollX: number;
  readonly scrollY: number;
  readonly unit: CuaCoordinateUnit;
}

export interface CuaPoint {
  readonly x: number;
  readonly y: number;
}

export type CoordinateValidationResult =
  | { readonly ok: true; readonly point: CuaPoint; readonly unit: CuaCoordinateUnit }
  | { readonly ok: false; readonly outcome: CuaRefusedOutcome };

export function validateCoordinatePoint(
  space: CuaCoordinateSpace,
  point: CuaPoint,
  unit: CuaCoordinateUnit = space.unit,
): CoordinateValidationResult {
  if (
    !Number.isFinite(space.pixelWidth) ||
    !Number.isFinite(space.pixelHeight) ||
    !Number.isFinite(space.logicalWidth) ||
    !Number.isFinite(space.logicalHeight) ||
    !Number.isFinite(space.scale) ||
    space.pixelWidth <= 0 ||
    space.pixelHeight <= 0 ||
    space.logicalWidth <= 0 ||
    space.logicalHeight <= 0 ||
    space.scale <= 0
  ) {
    return {
      ok: false,
      outcome: refusedOutcome(
        "missing_coordinate_frame",
        `Invalid coordinate space for image "${space.imageId}"`,
        {
          details: { imageId: space.imageId },
        },
      ),
    };
  }

  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return {
      ok: false,
      outcome: refusedOutcome(
        "out_of_bounds",
        `Non-finite coordinates (${String(point.x)}, ${String(point.y)}) rejected`,
        {
          details: { imageId: space.imageId, x: point.x, y: point.y, unit },
        },
      ),
    };
  }

  const minX = unit === "pixel" ? 0 : space.logicalOriginX;
  const maxX = unit === "pixel" ? space.pixelWidth : space.logicalOriginX + space.logicalWidth;
  const minY = unit === "pixel" ? 0 : space.logicalOriginY;
  const maxY = unit === "pixel" ? space.pixelHeight : space.logicalOriginY + space.logicalHeight;

  if (point.x < minX || point.x >= maxX || point.y < minY || point.y >= maxY) {
    return {
      ok: false,
      outcome: refusedOutcome(
        "out_of_bounds",
        `Coordinate (${point.x}, ${point.y}) [${unit}] is outside captured frame bounds [${minX}, ${maxX}) x [${minY}, ${maxY}) for image "${space.imageId}"`,
        {
          details: {
            imageId: space.imageId,
            unit,
            point,
            bounds: { minX, maxX, minY, maxY },
          },
        },
      ),
    };
  }

  return { ok: true, point, unit };
}

export type CoordinateTransformResult =
  | { readonly ok: true; readonly point: CuaPoint; readonly unit: CuaCoordinateUnit }
  | { readonly ok: false; readonly outcome: CuaRefusedOutcome };

export function transformCoordinatePoint(
  space: CuaCoordinateSpace,
  point: CuaPoint,
  fromUnit: CuaCoordinateUnit,
  toUnit: CuaCoordinateUnit,
): CoordinateTransformResult {
  const checked = validateCoordinatePoint(space, point, fromUnit);
  if (!checked.ok) {
    return checked;
  }

  if (fromUnit === toUnit) {
    return { ok: true, point: { x: point.x, y: point.y }, unit: toUnit };
  }

  const scaleX = space.pixelWidth / space.logicalWidth;
  const scaleY = space.pixelHeight / space.logicalHeight;

  if (fromUnit === "pixel" && toUnit === "logical") {
    return {
      ok: true,
      point: {
        x: space.logicalOriginX + point.x / scaleX,
        y: space.logicalOriginY + point.y / scaleY,
      },
      unit: "logical",
    };
  }

  return {
    ok: true,
    point: {
      x: (point.x - space.logicalOriginX) * scaleX,
      y: (point.y - space.logicalOriginY) * scaleY,
    },
    unit: "pixel",
  };
}

export interface CuaRawEvidence<TRaw = unknown> {
  readonly surface: CuaSurface;
  readonly hostId: string;
  readonly targetId: string;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly rootId?: string | undefined;
  readonly coordinateSpace?: CuaCoordinateSpace | undefined;
  readonly text?: string | undefined;
  readonly imageBase64?: string | undefined;
  readonly imageMimeType?: string | undefined;
  readonly raw?: TRaw | undefined;
}
