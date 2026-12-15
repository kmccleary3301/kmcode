import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  type ApertureEmbedTokenIssueInput,
  ApertureEmbedTokenPayloadSchema,
  type ApertureEmbedTokenPayload,
  type ApertureEmbedTokenVerificationInput,
} from "@t3tools/shared/apertureEmbed";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "../auth/utils.ts";

const SIGNING_SECRET_NAME = "aperture-embed-signing-key";
const decodePayload = Schema.decodeUnknownOption(ApertureEmbedTokenPayloadSchema);

const canonicalPayloadJson = (payload: ApertureEmbedTokenPayload): string =>
  JSON.stringify({
    refId: payload.refId,
    threadId: payload.threadId,
    entity: payload.entity,
    project: payload.project,
    asOf: payload.asOf,
  });

const decodeApertureEmbedToken = (token: string, threadId: string) => {
  const [encodedPayload, signature, extra] = token.split(".");
  if (encodedPayload === undefined || signature === undefined || extra !== undefined) return null;

  let payloadJson: string;
  let decoded: unknown;
  try {
    payloadJson = base64UrlDecodeUtf8(encodedPayload);
    decoded = JSON.parse(payloadJson);
  } catch {
    return null;
  }

  const payload = decodePayload(decoded);
  if (Option.isNone(payload)) return null;
  if (payload.value.threadId !== threadId) return null;
  if (canonicalPayloadJson(payload.value) !== payloadJson) return null;
  return { payload: payload.value, payloadJson, signature };
};

export class ApertureEmbedToken extends Context.Service<
  ApertureEmbedToken,
  {
    readonly issue: (
      input: ApertureEmbedTokenIssueInput,
    ) => Effect.Effect<string, ServerSecretStore.SecretStoreError>;
    readonly verify: (
      input: ApertureEmbedTokenVerificationInput,
    ) => Effect.Effect<
      Option.Option<ApertureEmbedTokenPayload>,
      ServerSecretStore.SecretStoreError
    >;
  }
>()("t3/aperture/ApertureEmbedToken") {}

const make = Effect.gen(function* () {
  const signer = yield* PayloadSigner.make(SIGNING_SECRET_NAME);

  return ApertureEmbedToken.of({
    issue: Effect.fn("ApertureEmbedToken.issue")(function* (input) {
      const payloadJson = canonicalPayloadJson(input);
      const encodedPayload = base64UrlEncode(payloadJson);
      const signature = yield* signer.sign(payloadJson);
      return `${encodedPayload}.${signature}`;
    }),
    verify: Effect.fn("ApertureEmbedToken.verify")(function* ({ token, threadId }) {
      const decoded = decodeApertureEmbedToken(token, threadId);
      if (decoded === null) return Option.none();
      const valid = yield* signer.verify(decoded.payloadJson, decoded.signature);
      return valid ? Option.some(decoded.payload) : Option.none();
    }),
  });
});

export const layer = Layer.effect(ApertureEmbedToken, make);
