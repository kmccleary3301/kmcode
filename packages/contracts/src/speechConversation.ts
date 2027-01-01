import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

const captureId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const sdp = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65_536));
const text = Schema.String.check(Schema.isMaxLength(100_000));
const level = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

// Only a client-owned media offer may open a call. No RPC command can open host speakers.
export const SpeechConversationCommand = Schema.Union([
  Schema.Struct({ type: Schema.Literal("probe"), threadId: ThreadId }),
  Schema.Struct({
    type: Schema.Literal("live_connect"),
    threadId: ThreadId,
    sdpOffer: sdp,
    voice: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  }),
  Schema.Struct({ type: Schema.Literal("dictation_start"), threadId: ThreadId, captureId }),
  Schema.Struct({ type: Schema.Literal("stop") }),
  Schema.Struct({ type: Schema.Literal("ping") }),
]);
export type SpeechConversationCommand = typeof SpeechConversationCommand.Type;

export const SpeechConversationEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("available"),
    live: Schema.Boolean,
    dictation: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("connected"), sdpAnswer: sdp }),
  Schema.Struct({ type: Schema.Literal("pong") }),
  Schema.Struct({ type: Schema.Literal("error"), message: text }),
  Schema.Struct({
    type: Schema.Literal("live_phase"),
    phase: Schema.Literals(["connecting", "listening", "working", "speaking", "muted", "error"]),
  }),
  Schema.Struct({ type: Schema.Literal("live_levels"), input: level, output: level }),
  Schema.Struct({
    type: Schema.Literal("live_transcript"),
    role: Schema.Literals(["user", "assistant"]),
    turn: Schema.Int,
    text,
    final: Schema.Boolean,
  }),
  Schema.Struct({ type: Schema.Literal("live_end"), error: Schema.optionalKey(text) }),
  Schema.Struct({
    type: Schema.Literal("dictation_state"),
    captureId,
    state: Schema.Literals(["starting", "recording", "transcribing"]),
  }),
  Schema.Struct({ type: Schema.Literal("dictation_levels"), captureId, level }),
  Schema.Struct({ type: Schema.Literal("dictation_transcript"), captureId, text }),
  Schema.Struct({
    type: Schema.Literal("dictation_end"),
    captureId,
    text,
    error: Schema.optionalKey(text),
  }),
]);
export type SpeechConversationEvent = typeof SpeechConversationEvent.Type;
