import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect, it } from "@effect/vitest";

import type { ApertureEmbedTokenIssueInput } from "@t3tools/shared/apertureEmbed";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ApertureEmbedToken from "./ApertureEmbedToken.ts";

const payload = {
  refId: "embed-ref",
  threadId: "thread-1",
  entity: "acme",
  project: "widgets",
  asOf: "2025-01-02T03:04:05Z",
} satisfies ApertureEmbedTokenIssueInput;

const secretStore: ServerSecretStore.ServerSecretStore["Service"] = {
  get: () => Effect.succeed(Option.none()),
  set: () => Effect.void,
  create: () => Effect.void,
  getOrCreateRandom: (_name, bytes) => Effect.succeed(new Uint8Array(bytes).fill(42)),
  remove: () => Effect.void,
};

const testLayer = ApertureEmbedToken.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      NodeCrypto.layer,
      Layer.succeed(ServerSecretStore.ServerSecretStore, secretStore),
    ),
  ),
);

describe("Aperture embed token verification", () => {
  it.effect("accepts a correctly signed token for its bound thread", () =>
    Effect.gen(function* () {
      const tokens = yield* ApertureEmbedToken.ApertureEmbedToken;
      const token = yield* tokens.issue(payload);
      const verified = yield* tokens.verify({ token, threadId: payload.threadId });

      expect(Option.isSome(verified)).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects an invalid token", () =>
    Effect.gen(function* () {
      const tokens = yield* ApertureEmbedToken.ApertureEmbedToken;
      const verified = yield* tokens.verify({ token: "not-a-token", threadId: payload.threadId });

      expect(Option.isNone(verified)).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects a token whose signature has been tampered with", () =>
    Effect.gen(function* () {
      const tokens = yield* ApertureEmbedToken.ApertureEmbedToken;
      const token = yield* tokens.issue(payload);
      const tamperedToken = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
      const verified = yield* tokens.verify({
        token: tamperedToken,
        threadId: payload.threadId,
      });

      expect(Option.isNone(verified)).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects a valid token when used by a different thread", () =>
    Effect.gen(function* () {
      const tokens = yield* ApertureEmbedToken.ApertureEmbedToken;
      const token = yield* tokens.issue(payload);
      const verified = yield* tokens.verify({ token, threadId: "thread-2" });

      expect(Option.isNone(verified)).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );
});
