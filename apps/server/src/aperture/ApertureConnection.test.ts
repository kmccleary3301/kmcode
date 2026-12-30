import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ApertureConnection from "./ApertureConnection.ts";

const RUN = "/research/llm/runs/7hjxw8ew";
const GONE = "/research/llm/runs/gone";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const runDto = {
  path: RUN,
  status: "ok",
  kind: "run",
  entity: "research",
  project: "llm",
  id: "7hjxw8ew",
  title: "baseline",
  state: "running",
  tone: "active",
  detail: "kyle · 2h 4m",
  updated_at: "2026-12-26T10:00:00Z",
  live: true,
};
const { updated_at: updatedAt, ...runFields } = runDto;
const runCard = { ...runFields, updatedAt };

const secretStore: ServerSecretStore.ServerSecretStore["Service"] = {
  get: () => Effect.succeedSome(new TextEncoder().encode("read-key")),
  set: () => Effect.void,
  create: () => Effect.void,
  getOrCreateRandom: (_name, bytes) => Effect.succeed(new Uint8Array(bytes)),
  remove: () => Effect.void,
};

interface Sent {
  readonly url: string;
  readonly authorization: string | undefined;
}

/** `respond` returns null when nothing answers. */
const connect = (respond: (url: URL) => Response | null, enabled = true) => {
  const sent: Sent[] = [];
  const client = HttpClient.make((request, url) => {
    sent.push({ url: url.toString(), authorization: request.headers.authorization });
    const response = respond(url);
    return response === null
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response));
  });
  const layer = ApertureConnection.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, client),
        Layer.succeed(ServerSecretStore.ServerSecretStore, secretStore),
        ServerSettings.layerTest({ aperture: { enabled, apiUrl: "https://aperture.invalid" } }),
      ),
    ),
  );
  return { layer, sent };
};

const resolve = (paths: ReadonlyArray<string>) =>
  ApertureConnection.ApertureConnection.pipe(
    Effect.flatMap((connection) => connection.resolveObjects(paths)),
  );

describe("Aperture objects", () => {
  it.effect("answers every path in the order asked, with the configured key", () =>
    Effect.gen(function* () {
      const { layer, sent } = connect(() =>
        Response.json({ objects: [runDto, { path: GONE, status: "unavailable" }] }),
      );
      const objects = yield* resolve([GONE, RUN]).pipe(Effect.provide(layer));
      expect(objects).toEqual([{ path: GONE, status: "unavailable" }, runCard]);
      expect(sent).toEqual([
        {
          url: "https://aperture.invalid/api/v1/objects/resolve",
          authorization: "Bearer read-key",
        },
      ]);
      expect(encodeJson(objects)).not.toContain("read-key");
    }),
  );

  it.effect.each([
    { name: "is off", enabled: false, respond: () => Response.json({ objects: [runDto] }) },
    { name: "is unreachable", enabled: true, respond: () => null },
    { name: "is too old", enabled: true, respond: () => new Response("", { status: 404 }) },
    { name: "refuses the key", enabled: true, respond: () => new Response("", { status: 401 }) },
    { name: "answers nonsense", enabled: true, respond: () => new Response("<html>") },
  ])("reports every path unavailable when Aperture $name", ({ enabled, respond }) =>
    Effect.gen(function* () {
      const { layer, sent } = connect(respond, enabled);
      expect(yield* resolve([RUN, GONE]).pipe(Effect.provide(layer))).toEqual([
        { path: RUN, status: "unavailable" },
        { path: GONE, status: "unavailable" },
      ]);
      expect(sent).toHaveLength(enabled ? 1 : 0);
    }),
  );

  it.effect("lists the projects of every entity the key belongs to", () =>
    Effect.gen(function* () {
      const respond = (url: URL) =>
        url.pathname.endsWith("/viewer")
          ? Response.json({
              user: { id: "u", username: "kyle" },
              memberships: ["closed", "research", "gone"].map((name) => ({ entity: { name } })),
            })
          : url.pathname.includes("/gone/")
            ? new Response("", { status: 404 })
            : url.pathname.includes("/closed/")
              ? new Response("", { status: 403 })
              : Response.json([{ name: "llm" }, { name: "vision" }]);
      const readable = ApertureConnection.ApertureConnection.pipe(
        Effect.flatMap((connection) => connection.readableProjects),
      );
      expect(yield* readable.pipe(Effect.provide(connect(respond).layer))).toEqual([
        { entity: "research", project: "llm" },
        { entity: "research", project: "vision" },
      ]);
      const off = connect(respond, false);
      expect(yield* readable.pipe(Effect.provide(off.layer), Effect.flip)).toMatchObject({
        code: "unreachable",
      });
      expect(off.sent).toEqual([]);
    }),
  );

  it.effect("searches with only the filters given", () =>
    Effect.gen(function* () {
      const { layer, sent } = connect(() => Response.json({ objects: [runDto] }));
      const connection = yield* ApertureConnection.ApertureConnection.pipe(Effect.provide(layer));
      expect(
        yield* connection.searchObjects({ text: "a&b", kinds: ["run", "sweep"], entity: "lab" }),
      ).toEqual([runCard]);
      expect(sent[0]?.url).toBe(
        "https://aperture.invalid/api/v1/objects/search?q=a%26b&limit=20&kinds=run%2Csweep&entity=lab",
      );
    }),
  );
});
