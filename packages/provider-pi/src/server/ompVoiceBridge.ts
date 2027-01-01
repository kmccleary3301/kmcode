import { type SpeechConversationEvent, ThreadId } from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

export type OmpVoiceNativeEvent = Extract<
  SpeechConversationEvent,
  | { readonly type: "live_phase" }
  | { readonly type: "live_levels" }
  | { readonly type: "live_transcript" }
  | { readonly type: "live_end" }
  | { readonly type: "dictation_state" }
  | { readonly type: "dictation_levels" }
  | { readonly type: "dictation_transcript" }
  | { readonly type: "dictation_end" }
>;

export type OmpVoiceMode = "live" | "dictation";

export type OmpVoiceLeaseEndReason = "native_end" | "stopped" | "session_closed";

export interface OmpVoiceAvailability {
  readonly live: boolean;
  readonly dictation: boolean;
}

export interface OmpVoiceStopResult {
  readonly text?: string;
}

export interface OmpVoiceLease {
  readonly threadId: ThreadId;
  readonly mode: OmpVoiceMode;
  readonly captureId?: string;
  readonly events: Queue.Queue<OmpVoiceNativeEvent, Cause.Done>;
  readonly ended: Deferred.Deferred<OmpVoiceLeaseEndReason>;
  readonly connectLive: (input: {
    readonly sdpOffer: string;
    readonly voice?: string;
  }) => Effect.Effect<{ readonly sdpAnswer: string }, OmpVoiceError>;
  readonly startDictation: (input: {
    readonly captureId: string;
  }) => Effect.Effect<void, OmpVoiceError>;
  readonly stop: Effect.Effect<OmpVoiceStopResult>;
}

export type OmpVoiceLeaseRequest =
  | { readonly threadId: ThreadId; readonly mode: "live" }
  | {
      readonly threadId: ThreadId;
      readonly mode: "dictation";
      readonly captureId: string;
      readonly allowHostMic: boolean;
    };

export const OmpVoiceErrorReason = Schema.Literals([
  "thread_not_attached",
  "host_mic_forbidden",
  "busy",
  "session_closed",
  "invalid_request",
  "rpc_failed",
  "timeout",
]);
export type OmpVoiceErrorReason = typeof OmpVoiceErrorReason.Type;

export class OmpVoiceError extends Schema.TaggedError<OmpVoiceError>()("OmpVoiceError", {
  reason: OmpVoiceErrorReason,
  userMessage: Schema.optional(Schema.String),
}) {
  override get message(): string {
    if (this.userMessage !== undefined && this.userMessage.length > 0) {
      return this.userMessage;
    }
    switch (this.reason) {
      case "thread_not_attached":
        return "This thread does not have an active Oh My Pi session.";
      case "host_mic_forbidden":
        return "Host microphone dictation is only available on the local desktop app.";
      case "busy":
        return "A voice session is already active on this thread.";
      case "session_closed":
        return "The Oh My Pi session closed.";
      case "invalid_request":
        return "Invalid voice request.";
      case "timeout":
        return "The Oh My Pi voice operation timed out.";
      case "rpc_failed":
        return "The Oh My Pi voice operation failed.";
    }
  }
}

export interface OmpVoiceSessionRegistration {
  readonly probe: (
    threadId: ThreadId,
    allowHostMic: boolean,
  ) => Effect.Effect<OmpVoiceAvailability>;
  readonly acquireLease: (
    request: OmpVoiceLeaseRequest,
  ) => Effect.Effect<OmpVoiceLease, OmpVoiceError, Scope.Scope>;
}

const OMP_VOICE_NATIVE_FRAME_TYPES: ReadonlySet<string> = new Set([
  "live_phase",
  "live_levels",
  "live_transcript",
  "live_end",
  "dictation_state",
  "dictation_levels",
  "dictation_transcript",
  "dictation_end",
]);

const LIVE_PHASES = new Set(["connecting", "listening", "working", "speaking", "muted", "error"]);
const DICTATION_STATES = new Set(["starting", "recording", "transcribing"]);
const MAX_WIRE_TEXT_LENGTH = 100_000;
const MAX_CAPTURE_ID_LENGTH = 128;

export function isOmpVoiceNativeFrameType(type: unknown): type is OmpVoiceNativeEvent["type"] {
  return typeof type === "string" && OMP_VOICE_NATIVE_FRAME_TYPES.has(type);
}

function clampUnitLevel(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function boundText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.length <= MAX_WIRE_TEXT_LENGTH ? value : value.slice(0, MAX_WIRE_TEXT_LENGTH);
}

function validCaptureId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value.length === 0 || value.length > MAX_CAPTURE_ID_LENGTH) return undefined;
  return value;
}

/** Validates and strips a raw OMP stdout voice frame to the exact contract shape for `mode`. */
export function parseOmpVoiceNativeEvent(
  record: Record<string, unknown>,
  mode: OmpVoiceMode,
  expectedCaptureId?: string,
): OmpVoiceNativeEvent | undefined {
  const type = record["type"];
  if (mode === "live") {
    switch (type) {
      case "live_phase": {
        const phase = record["phase"];
        if (typeof phase !== "string" || !LIVE_PHASES.has(phase)) return undefined;
        return {
          type: "live_phase",
          phase: phase as Extract<OmpVoiceNativeEvent, { type: "live_phase" }>["phase"],
        };
      }
      case "live_levels": {
        const input = clampUnitLevel(record["input"]);
        const output = clampUnitLevel(record["output"]);
        if (input === undefined || output === undefined) return undefined;
        return { type: "live_levels", input, output };
      }
      case "live_transcript": {
        const role = record["role"];
        const turn = record["turn"];
        const text = boundText(record["text"]);
        const final = record["final"];
        if (
          (role !== "user" && role !== "assistant") ||
          typeof turn !== "number" ||
          !Number.isSafeInteger(turn) ||
          text === undefined ||
          typeof final !== "boolean"
        ) {
          return undefined;
        }
        return { type: "live_transcript", role, turn, text, final };
      }
      case "live_end": {
        const error = record["error"] === undefined ? undefined : boundText(record["error"]);
        if (record["error"] !== undefined && error === undefined) return undefined;
        return error === undefined ? { type: "live_end" } : { type: "live_end", error };
      }
      default:
        return undefined;
    }
  }

  const captureId = validCaptureId(record["captureId"]);
  if (
    captureId === undefined ||
    (expectedCaptureId !== undefined && captureId !== expectedCaptureId)
  ) {
    return undefined;
  }
  switch (type) {
    case "dictation_state": {
      const state = record["state"];
      if (typeof state !== "string" || !DICTATION_STATES.has(state)) return undefined;
      return {
        type: "dictation_state",
        captureId,
        state: state as Extract<OmpVoiceNativeEvent, { type: "dictation_state" }>["state"],
      };
    }
    case "dictation_levels": {
      const level = clampUnitLevel(record["level"]);
      if (level === undefined) return undefined;
      return { type: "dictation_levels", captureId, level };
    }
    case "dictation_transcript": {
      const text = boundText(record["text"]);
      if (text === undefined) return undefined;
      return { type: "dictation_transcript", captureId, text };
    }
    case "dictation_end": {
      const text = boundText(record["text"]);
      if (text === undefined) return undefined;
      const error = record["error"] === undefined ? undefined : boundText(record["error"]);
      if (record["error"] !== undefined && error === undefined) return undefined;
      return error === undefined
        ? { type: "dictation_end", captureId, text }
        : { type: "dictation_end", captureId, text, error };
    }
    default:
      return undefined;
  }
}

export function normalizeSdpAnswer(value: unknown): string | undefined {
  if (!Predicate.isObject(value)) return undefined;
  const raw = value["sdpAnswer"];
  if (typeof raw !== "string") return undefined;
  if (raw.trim().length === 0 || raw.length > 65_536) return undefined;
  return raw;
}

const sessionsByThread = new Map<ThreadId, OmpVoiceSessionRegistration>();
const activeLeaseTokensByThread = new Map<ThreadId, symbol>();

export function registerOmpVoiceSession(
  threadId: ThreadId,
  registration: OmpVoiceSessionRegistration,
): void {
  sessionsByThread.set(threadId, registration);
}

export function unregisterOmpVoiceSession(
  threadId: ThreadId,
  registration: OmpVoiceSessionRegistration,
): void {
  if (sessionsByThread.get(threadId) === registration) {
    sessionsByThread.delete(threadId);
  }
}

export const probeOmpThreadVoice = Effect.fn("OmpVoiceBridge.probe")(function* (input: {
  readonly threadId: ThreadId;
  readonly allowHostMic: boolean;
}): Effect.fn.Return<OmpVoiceAvailability> {
  const session = sessionsByThread.get(input.threadId);
  if (session === undefined) {
    return { live: false, dictation: false };
  }
  const availability = yield* session.probe(input.threadId, input.allowHostMic);
  return {
    live: availability.live,
    dictation: input.allowHostMic && availability.dictation,
  };
});

export const acquireOmpVoiceLease = Effect.fn("OmpVoiceBridge.acquireLease")(function* (
  request: OmpVoiceLeaseRequest,
): Effect.fn.Return<OmpVoiceLease, OmpVoiceError, Scope.Scope> {
  if (request.mode === "dictation" && !request.allowHostMic) {
    return yield* new OmpVoiceError({ reason: "host_mic_forbidden" });
  }
  const session = sessionsByThread.get(request.threadId);
  if (session === undefined) {
    return yield* new OmpVoiceError({ reason: "thread_not_attached" });
  }
  const token = Symbol("omp-voice-lease");
  yield* Effect.acquireRelease(
    Effect.suspend(() => {
      if (activeLeaseTokensByThread.has(request.threadId)) {
        return Effect.fail(new OmpVoiceError({ reason: "busy" }));
      }
      activeLeaseTokensByThread.set(request.threadId, token);
      return Effect.void;
    }),
    () =>
      Effect.sync(() => {
        if (activeLeaseTokensByThread.get(request.threadId) === token) {
          activeLeaseTokensByThread.delete(request.threadId);
        }
      }),
  );
  return yield* session.acquireLease(request);
});
