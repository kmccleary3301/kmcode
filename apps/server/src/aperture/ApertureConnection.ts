import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  ApertureObjectCard,
  ApertureObjectUnavailable,
  type ApertureProjectRef,
  type ApertureObjectEntry,
  type ApertureConnectionError as ApertureConnectionErrorType,
  type ApertureConnectionErrorCode,
} from "@t3tools/contracts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";

const API_KEY_SECRET_NAME = "aperture-api-key";
const REQUEST_TIMEOUT = Duration.seconds(15);

const ApertureViewerDto = Schema.Struct({
  user: Schema.Struct({
    id: Schema.String,
    username: Schema.String,
    email: Schema.optionalKey(Schema.NullOr(Schema.String)),
    display_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  memberships: Schema.Array(
    Schema.Struct({
      entity: Schema.Struct({ name: Schema.String }),
    }),
  ),
});
export type ApertureViewer = typeof ApertureViewerDto.Type;

const ApertureProjectDto = Schema.Struct({
  name: Schema.String,
  display_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ApertureProject = typeof ApertureProjectDto.Type;

const ApertureObjectDto = ApertureObjectCard.pipe(Schema.encodeKeys({ updatedAt: "updated_at" }));
const ResolveObjectsResponse = Schema.Struct({
  objects: Schema.Array(Schema.Union([ApertureObjectDto, ApertureObjectUnavailable])),
});
const SearchObjectsResponse = Schema.Struct({ objects: Schema.Array(ApertureObjectDto) });
const encodePaths = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ paths: Schema.Array(Schema.String) })),
);

export interface ApertureObjectSearch {
  readonly text: string;
  readonly kinds?: ReadonlyArray<string> | undefined;
  readonly entity?: string | undefined;
  readonly project?: string | undefined;
  readonly limit?: number | undefined;
}

const HealthResponse = Schema.Struct({ status: Schema.String });

export interface ApertureRequestInput {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body: string | null;
  readonly accept: string | null;
}

export class ApertureConnection extends Context.Service<
  ApertureConnection,
  {
    readonly viewer: Effect.Effect<ApertureViewer, ApertureConnectionErrorType>;
    readonly projects: (
      entity: string,
    ) => Effect.Effect<ReadonlyArray<ApertureProject>, ApertureConnectionErrorType>;
    /** The entity's projects the key can read: none when the entity is missing or closed to it. */
    readonly readableProjectsIn: (
      entity: string,
    ) => Effect.Effect<ReadonlyArray<ApertureProjectRef>, ApertureConnectionErrorType>;
    /** Every project the key can read, across the entities it belongs to. */
    readonly readableProjects: Effect.Effect<
      ReadonlyArray<ApertureProjectRef>,
      ApertureConnectionErrorType
    >;
    readonly health: Effect.Effect<boolean, ApertureConnectionErrorType>;
    readonly ready: Effect.Effect<boolean, ApertureConnectionErrorType>;
    /** One entry per path, in order. Anything that keeps Aperture from answering is "unavailable". */
    readonly resolveObjects: (
      paths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<ApertureObjectEntry>>;
    readonly searchObjects: (
      search: ApertureObjectSearch,
    ) => Effect.Effect<ReadonlyArray<ApertureObjectCard>, ApertureConnectionErrorType>;
    readonly request: (
      input: ApertureRequestInput,
    ) => Effect.Effect<
      HttpClientResponse.HttpClientResponse,
      ApertureConnectionErrorType,
      Scope.Scope
    >;
  }
>()("t3/aperture/ApertureConnection") {}

const connectionError = (
  code: ApertureConnectionErrorCode,
  message: string,
): ApertureConnectionErrorType => ({ _tag: "ApertureConnectionError", code, message });

const make = Effect.gen(function* () {
  const httpClient = HttpClient.withScope(yield* HttpClient.HttpClient);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;

  const apiUrl = Effect.gen(function* () {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(() =>
        connectionError("unreachable", "Aperture API settings could not be read."),
      ),
    );
    const baseUrl = settings.aperture.apiUrl.trim().replace(/\/+$/u, "");
    if (baseUrl.length === 0) {
      return yield* Effect.fail(
        connectionError("unreachable", "Aperture API URL is not configured."),
      );
    }
    const parsedUrl = yield* Effect.try({
      try: () => new URL(baseUrl),
      catch: () => connectionError("bad_response", "Aperture API URL is invalid."),
    });
    if (
      (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") ||
      parsedUrl.username.length > 0 ||
      parsedUrl.password.length > 0 ||
      parsedUrl.search.length > 0 ||
      parsedUrl.hash.length > 0
    ) {
      return yield* Effect.fail(connectionError("bad_response", "Aperture API URL is invalid."));
    }
    return baseUrl;
  });

  const apiToken = Effect.gen(function* () {
    const storedKey = yield* secretStore
      .get(API_KEY_SECRET_NAME)
      .pipe(
        Effect.mapError(() =>
          connectionError("unreachable", "Aperture API credentials could not be read."),
        ),
      );
    if (storedKey._tag === "None") {
      return yield* Effect.fail(
        connectionError("unauthorized", "Aperture API key is not configured."),
      );
    }
    const token = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(storedKey.value),
      catch: () => connectionError("unauthorized", "Aperture API key is invalid."),
    });
    if (token.trim().length === 0) {
      return yield* Effect.fail(
        connectionError("unauthorized", "Aperture API key is not configured."),
      );
    }
    return token;
  });

  const request = Effect.fn("ApertureConnection.request")((input: ApertureRequestInput) =>
    Effect.gen(function* () {
      const [baseUrl, token] = yield* Effect.all([apiUrl, apiToken]);
      const base = new URL(baseUrl);
      const url = yield* Effect.try({
        try: () => new URL(input.path, `${base.origin}/`),
        catch: () =>
          connectionError("bad_response", "Aperture API URL or request path is invalid."),
      });
      if (url.origin !== base.origin || url.hash.length > 0) {
        return yield* Effect.fail(
          connectionError("bad_response", "Aperture request path is invalid."),
        );
      }

      let upstreamRequest = HttpClientRequest.make(input.method)(url).pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.setHeaders({
          "accept-encoding": "identity",
          ...(input.accept === null ? {} : { accept: input.accept }),
        }),
      );
      if (input.body !== null) {
        upstreamRequest = upstreamRequest.pipe(
          HttpClientRequest.bodyText(input.body, "application/json"),
        );
      }
      return yield* httpClient.execute(upstreamRequest).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError(() =>
          connectionError("unreachable", "Aperture is unreachable or did not respond in time."),
        ),
        Effect.flatMap((response) => {
          if (response.status === 401) {
            return Effect.fail(connectionError("unauthorized", "Aperture rejected the API key."));
          }
          if (response.status === 403) {
            return Effect.fail(
              connectionError("forbidden", "The Aperture API key does not have read access."),
            );
          }
          return Effect.succeed(response);
        }),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      );
    }),
  );

  const decodeJson = <A, I>(
    response: HttpClientResponse.HttpClientResponse,
    schema: Schema.Codec<A, I>,
  ): Effect.Effect<A, ApertureConnectionErrorType> =>
    response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(() =>
        connectionError("bad_response", "Aperture returned an invalid response."),
      ),
    );

  const readJson = <A, I>(
    input: ApertureRequestInput,
    schema: Schema.Codec<A, I>,
    /** What a 404 means for this path; an error unless given. */
    missing?: Effect.Effect<A, ApertureConnectionErrorType>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const response = yield* request(input);
        if (response.status === 404 && missing !== undefined) return yield* missing;
        if (response.status < 200 || response.status >= 300) {
          return yield* Effect.fail(
            connectionError("bad_response", `Aperture returned HTTP ${response.status}.`),
          );
        }
        return yield* decodeJson(response, schema);
      }),
    );

  const health = Effect.scoped(
    Effect.gen(function* () {
      const baseUrl = yield* apiUrl;
      const url = new URL("/healthz", `${baseUrl}/`);
      const response = yield* httpClient.execute(HttpClientRequest.get(url)).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError(() =>
          connectionError("unreachable", "Aperture health check timed out or could not connect."),
        ),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      );
      if (response.status < 200 || response.status >= 300) return false;
      const status = yield* decodeJson(response, HealthResponse);
      return status.status === "ok";
    }),
  );

  const ready = Effect.scoped(
    Effect.gen(function* () {
      const baseUrl = yield* apiUrl;
      const url = new URL("/readyz", `${baseUrl}/`);
      const response = yield* httpClient.execute(HttpClientRequest.get(url)).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError(() =>
          connectionError(
            "unreachable",
            "Aperture readiness check timed out or could not connect.",
          ),
        ),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      );
      return response.status >= 200 && response.status < 300;
    }),
  );

  const resolveObjects = Effect.fn("ApertureConnection.resolveObjects")(
    (paths: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const { aperture } = yield* serverSettings.getSettings;
        if (!aperture.enabled) return [];
        const { objects } = yield* readJson(
          {
            method: "POST",
            path: "/api/v1/objects/resolve",
            body: encodePaths({ paths }),
            accept: "application/json",
          },
          ResolveObjectsResponse,
        );
        return objects;
      }).pipe(
        Effect.orElseSucceed((): ReadonlyArray<ApertureObjectEntry> => []),
        Effect.map((objects) => {
          const byPath = new Map(objects.map((object) => [object.path, object]));
          return paths.map(
            (path): ApertureObjectEntry => byPath.get(path) ?? { path, status: "unavailable" },
          );
        }),
      ),
  );

  const searchObjects = Effect.fn("ApertureConnection.searchObjects")((
    search: ApertureObjectSearch,
  ) => {
    const query = new URLSearchParams({
      q: search.text,
      limit: String(search.limit ?? 20),
    });
    if (search.kinds !== undefined && search.kinds.length > 0) {
      query.set("kinds", search.kinds.join(","));
    }
    if (search.entity !== undefined) query.set("entity", search.entity);
    if (search.project !== undefined) query.set("project", search.project);
    return readJson(
      {
        method: "GET",
        path: `/api/v1/objects/search?${query}`,
        body: null,
        accept: "application/json",
      },
      SearchObjectsResponse,
      Effect.fail(
        connectionError(
          "bad_response",
          "Nothing found: the entity or project does not exist, or this Aperture server is too old to search for objects.",
        ),
      ),
    ).pipe(Effect.map(({ objects }) => objects));
  });

  const viewer = readJson(
    { method: "GET", path: "/api/v1/viewer", body: null, accept: "application/json" },
    ApertureViewerDto,
  );

  const projectsRequest = (entity: string): ApertureRequestInput => ({
    method: "GET",
    path: `/api/v1/entities/${encodeURIComponent(entity)}/projects`,
    body: null,
    accept: "application/json",
  });

  const projects = Effect.fn("ApertureConnection.projects")((entity: string) =>
    readJson(projectsRequest(entity), Schema.Array(ApertureProjectDto)),
  );

  const readableProjectsIn = Effect.fn("ApertureConnection.readableProjectsIn")((entity: string) =>
    readJson(projectsRequest(entity), Schema.Array(ApertureProjectDto), Effect.succeed([])).pipe(
      Effect.catchIf(
        (error) => error.code === "forbidden",
        () => Effect.succeed([]),
      ),
      Effect.map((list) => list.map(({ name }) => ({ entity, project: name }))),
    ),
  );

  const readableProjects = Effect.gen(function* () {
    const { aperture } = yield* serverSettings.getSettings.pipe(
      Effect.mapError(() => connectionError("unreachable", "Aperture settings could not be read.")),
    );
    if (!aperture.enabled) {
      return yield* Effect.fail(connectionError("unreachable", "Aperture is off."));
    }
    const { memberships } = yield* viewer;
    const entities = new Set(
      [aperture.defaultEntity.trim(), ...memberships.map(({ entity }) => entity.name)].filter(
        (entity) => entity !== "",
      ),
    );
    const found = yield* Effect.forEach(entities, readableProjectsIn, { concurrency: 4 });
    return found.flat();
  });

  return ApertureConnection.of({
    request,
    readableProjects,
    readableProjectsIn,
    resolveObjects,
    searchObjects,
    viewer,
    projects,
    health,
    ready,
  });
});

export const layer = Layer.effect(ApertureConnection, make);
