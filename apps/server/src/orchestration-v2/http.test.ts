import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthSessionId,
  type AuthEnvironmentScope,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  OrchestrationV2ThreadBoundedSnapshot,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as OrchestrationHttp from "./http.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

class OrchestrationTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.orchestration,
) {}

const NOW = DateTime.makeUnsafe("2026-12-06T00:00:00.000Z");
const THREAD = ThreadId.make("thread-etag-1");
const PROJECT = ProjectId.make("project-etag-1");
const PROVIDER = ProviderInstanceId.make("codex");

const decodeBoundedThreadSnapshot = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ThreadBoundedSnapshot),
);

function makeProjectedRow(index: number): OrchestrationV2ProjectedTurnItem {
  const id = TurnItemId.make(`item-${index}`);
  return {
    position: index,
    visibility: "local",
    sourceThreadId: THREAD,
    sourceItemId: id,
    item: {
      id,
      type: "command_execution",
      threadId: THREAD,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index + 1,
      status: "completed",
      title: `Command ${index}`,
      input: `cmd-${index}`,
      output: `output-${index}`,
      exitCode: 0,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    },
  };
}

function makeThreadProjection(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: THREAD,
      projectId: PROJECT,
      title: "ETag Thread",
      providerInstanceId: PROVIDER,
      modelSelection: { instanceId: PROVIDER, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: THREAD,
      },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      deletedAt: null,
      lastVisitedAt: null,
      settledOverride: null,
      settledAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: rows.map((row) => row.item),
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [...rows],
    updatedAt: NOW,
  };
}

it.effect("returns weak ETag and 304 Not Modified for unchanged bounded thread snapshots", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let allowed = true;
      let snapshotSequence = 3;
      let rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem> = [
        makeProjectedRow(0),
        makeProjectedRow(1),
        makeProjectedRow(2),
      ];

      const routes = HttpApiBuilder.layer(OrchestrationTestApi).pipe(
        Layer.provide(OrchestrationHttp.layer),
        Layer.provide(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadSnapshotWindow: (_threadId, options) =>
              Effect.succeed({
                schemaVersion: 1,
                snapshotSequence,
                projection: makeThreadProjection(rows),
                hasOlderTimelineRows: false,
                ...(options?.activityMode === "summary-v1"
                  ? { activityMode: "summary-v1" as const, activitySummaries: [] }
                  : {}),
              }),
          }),
        ),
        Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        Layer.provide(Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({})),
        Layer.provide(Layer.mock(ProjectionStore.ProjectionStoreV2)({})),
        Layer.provide(Layer.mock(ProjectStore.ProjectStoreV2)({})),
        Layer.provide(Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({})),
        Layer.provide(
          Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
            Effect.suspend(() =>
              effect.pipe(
                Effect.provideService(EnvironmentAuthenticatedPrincipal, {
                  sessionId: AuthSessionId.make("test-session"),
                  subject: "test",
                  method: "bearer-access-token",
                  scopes: new Set<AuthEnvironmentScope>(allowed ? ["orchestration:read"] : []),
                }),
              ),
            ),
          ),
        ),
        Layer.provide(HttpPlatform.layer),
        Layer.provide(Etag.layerWeak),
        Layer.provide(NodeServices.layer),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      const readBounded = (query: string, headers?: Record<string, string>) =>
        Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/orchestration/threads/${THREAD}/bounded${query}`, {
              headers: {
                [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
                ...headers,
              },
            }),
          ),
        );

      const initial = yield* readBounded("");
      expect(initial.status).toBe(200);
      expect(initial.headers.get("content-type")).toBe("application/json");
      expect(initial.headers.get("cache-control")).toBe("private, no-cache");
      const etag = initial.headers.get("etag");
      expect(etag).toMatch(/^W\/"tbs-[0-9a-f]{32}"$/);
      if (etag === null) throw new Error("Expected weak ETag header");
      const initialBody = decodeBoundedThreadSnapshot(yield* Effect.promise(() => initial.json()));
      expect(initialBody.projection.visibleTurnItems).toHaveLength(3);

      for (const ifNoneMatch of [etag, etag.replace(/^W\//, ""), `"other", ${etag}`, "*"]) {
        const unchanged = yield* readBounded("", { "if-none-match": ifNoneMatch });
        expect(unchanged.status).toBe(304);
        expect(unchanged.headers.get("etag")).toBe(etag);
        expect(unchanged.headers.get("cache-control")).toBe("private, no-cache");
        expect(unchanged.headers.get("vary")).toBe("Accept-Encoding");
        expect(yield* Effect.promise(() => unchanged.text())).toBe("");
      }

      // Different query flags produce a distinct representation and ETag.
      const summaryMode = yield* readBounded("?activityMode=summary-v1", {
        "if-none-match": etag,
      });
      expect(summaryMode.status).toBe(200);
      expect(summaryMode.headers.get("etag")).not.toBe(etag);

      // Advancing snapshotSequence invalidates the previous ETag.
      snapshotSequence = 4;
      rows = [...rows, makeProjectedRow(3)];
      const updated = yield* readBounded("", { "if-none-match": etag });
      expect(updated.status).toBe(200);
      const updatedEtag = updated.headers.get("etag");
      expect(updatedEtag).not.toBe(etag);
      if (updatedEtag === null) throw new Error("Expected updated weak ETag header");
      const updatedBody = decodeBoundedThreadSnapshot(yield* Effect.promise(() => updated.json()));
      expect(updatedBody.snapshotSequence).toBeGreaterThan(initialBody.snapshotSequence);

      // Authorization still gates before returning 304.
      allowed = false;
      const forbidden = yield* readBounded("", { "if-none-match": updatedEtag });
      expect(forbidden.status).toBe(403);
    }),
  ),
);
