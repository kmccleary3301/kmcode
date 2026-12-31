import * as Schema from "effect/Schema";

import { ApertureProjectRef } from "./agentTools.ts";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ApertureConnectionErrorCode = Schema.Literals([
  "unreachable",
  "unauthorized",
  "forbidden",
  "bad_response",
]);
export type ApertureConnectionErrorCode = typeof ApertureConnectionErrorCode.Type;

export const ApertureConnectionError = Schema.TaggedStruct("ApertureConnectionError", {
  code: ApertureConnectionErrorCode,
  message: Schema.String,
});
export type ApertureConnectionError = typeof ApertureConnectionError.Type;

export const ApertureTestConnectionInput = Schema.Struct({});
export type ApertureTestConnectionInput = typeof ApertureTestConnectionInput.Type;

export const ApertureTestConnectionResult = Schema.Struct({
  viewer: Schema.Struct({
    id: Schema.String,
    email: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
  }),
  projects: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      displayName: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type ApertureTestConnectionResult = typeof ApertureTestConnectionResult.Type;

export const ApertureFetchErrorCode = Schema.Literals([
  "unreachable",
  "unauthorized",
  "forbidden",
  "policy_denied",
  "pinned_live_denied",
  "too_large",
  "too_many_streams",
  "aborted",
  "bad_response",
  "invalid_ref",
]);
export type ApertureFetchErrorCode = typeof ApertureFetchErrorCode.Type;

export const ApertureFetchError = Schema.TaggedStruct("ApertureFetchError", {
  code: ApertureFetchErrorCode,
  message: Schema.String,
});
export type ApertureFetchError = typeof ApertureFetchError.Type;

export const ApertureFetchInput = Schema.Struct({
  threadId: ThreadId,
  embedToken: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
  mode: Schema.Literals(["pinned", "live"]),
  method: Schema.Literals(["GET", "POST"]),
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  body: Schema.NullOr(Schema.String),
  accept: Schema.NullOr(Schema.String),
});
export type ApertureFetchInput = typeof ApertureFetchInput.Type;

export const ApertureFetchStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("head"),
    status: Schema.Number,
    statusText: Schema.String,
    headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  }),
  Schema.Struct({
    type: Schema.Literal("chunk"),
    data: Schema.Uint8Array,
  }),
  Schema.Struct({ type: Schema.Literal("end") }),
]);
export type ApertureFetchStreamEvent = typeof ApertureFetchStreamEvent.Type;

export const APERTURE_OBJECTS_MAX = 50;

export const ApertureObjectCard = Schema.Struct({
  path: Schema.String,
  status: Schema.Literal("ok"),
  /** Open: Aperture adds kinds without a KM Code release. */
  kind: Schema.String,
  entity: Schema.String,
  project: Schema.String,
  id: Schema.String,
  title: Schema.String,
  state: Schema.NullOr(Schema.String),
  tone: Schema.Literals(["active", "ok", "warning", "error", "neutral"]),
  detail: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
  /** The card may still change. */
  live: Schema.Boolean,
});
export type ApertureObjectCard = typeof ApertureObjectCard.Type;

/** Not found, not readable, or Aperture could not be asked: a reader cannot tell which. */
export const ApertureObjectUnavailable = Schema.Struct({
  path: Schema.String,
  status: Schema.Literal("unavailable"),
});

export const ApertureObjectEntry = Schema.Union([ApertureObjectCard, ApertureObjectUnavailable]);
export type ApertureObjectEntry = typeof ApertureObjectEntry.Type;

export const ApertureResolveObjectsInput = Schema.Struct({
  paths: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(APERTURE_OBJECTS_MAX),
  ),
});
export type ApertureResolveObjectsInput = typeof ApertureResolveObjectsInput.Type;

/** One entry per path, in the order asked. */
export const ApertureResolveObjectsResult = Schema.Struct({
  objects: Schema.Array(ApertureObjectEntry),
});
export type ApertureResolveObjectsResult = typeof ApertureResolveObjectsResult.Type;

export const ApertureListProjectsInput = Schema.Struct({});

/** The projects the configured key can read. */
export const ApertureListProjectsResult = Schema.Struct({
  projects: Schema.Array(ApertureProjectRef),
});
export type ApertureListProjectsResult = typeof ApertureListProjectsResult.Type;

/** What an agent asks of the Aperture page its reader wrote from. */
export const AperturePageCall = Schema.Union([
  Schema.Struct({ type: Schema.Literal("read") }),
  Schema.Struct({
    type: Schema.Literal("run"),
    command: Schema.String,
    input: Schema.Unknown,
  }),
]);
export type AperturePageCall = typeof AperturePageCall.Type;

export const AperturePageAsk = Schema.Struct({ id: Schema.String, call: AperturePageCall });
export type AperturePageAsk = typeof AperturePageAsk.Type;

/** `pageId` names one loaded page, so it is the same page after its connection drops. */
export const AperturePageServeInput = Schema.Struct({
  pageId: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(64)),
});
export type AperturePageServeInput = typeof AperturePageServeInput.Type;

/** The page's answer as JSON text. Aperture owns its shape. */
export const AperturePageAnswerInput = Schema.Struct({
  id: Schema.String,
  result: Schema.String,
});
export type AperturePageAnswerInput = typeof AperturePageAnswerInput.Type;
