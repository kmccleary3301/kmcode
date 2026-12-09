import * as Crypto from "effect/Crypto";
import * as Hex from "effect/encoding/Hex";
import {
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
  OrchestrationV2ThreadBoundedSnapshot,
  ThreadId,
  TurnItemId,
  type OrchestrationProjectShell,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { HttpServerResponse } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { HttpApiSchemaError } from "effect/http-api/HttpApiError";
import * as SqlClient from "effect/sql/SqlClient";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  failEnvironmentNotFound,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import { matchesIfNoneMatch } from "../httpConditional.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import {
  buildBoundedThreadProjection,
  decodeThreadHistoryCursor,
  InvalidThreadHistoryCursorError,
  OLDER_THREAD_HISTORY_PAGE_POLICY,
  OLDER_THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
  OLDER_THREAD_USER_TURN_LIMIT,
  selectHistoryPageFromCursor,
  type SelectTimelinePageResult,
  type ThreadHistoryCursorPayload,
  type ThreadHistoryPrefix,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "./threadHistoryPaging.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { buildActiveShellSnapshot } from "./ShellStream.ts";
import { projectThreadProjectionForWire } from "./WireProjection.ts";

const encodeBoundedThreadSnapshotJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(OrchestrationV2ThreadBoundedSnapshot)),
);

function isThreadNotFound(error: unknown): boolean {
  return (
    Predicate.hasProperty(error, "cause") &&
    Predicate.hasProperty(error.cause, "_tag") &&
    error.cause._tag === "ProjectionStoreThreadNotFoundError"
  );
}

function selectHistoryPageFromCursorOrError<Row extends OrchestrationV2ProjectedTurnItem>(input: {
  readonly items: ReadonlyArray<Row>;
  readonly cursor: string;
  readonly snapshotSequence: number;
  readonly olderRowsBeforeItems?: boolean | undefined;
  readonly prefix?: ThreadHistoryPrefix | undefined;
}):
  | { readonly _tag: "ok"; readonly page: SelectTimelinePageResult<Row> }
  | { readonly _tag: "invalid_cursor" }
  | { readonly _tag: "error"; readonly cause: unknown } {
  try {
    return { _tag: "ok", page: selectHistoryPageFromCursor(input) };
  } catch (cause) {
    if (cause instanceof InvalidThreadHistoryCursorError) {
      return { _tag: "invalid_cursor" };
    }
    return { _tag: "error", cause };
  }
}

/**
 * Serves orchestration V2 snapshots over HTTP so clients can load the
 * (potentially large) shell and thread projections off the socket; gzip
 * compressible and cacheable — and then resume the WebSocket subscription via
 * `afterSequence`.
 */
export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "orchestration",
  Effect.fnUntraced(function* (handlers) {
    const crypto = yield* Crypto.Crypto;
    const sql = yield* SqlClient.SqlClient;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const projectEnrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;

    const enrichProjectShells = Effect.fn("http.orchestration.enrichProjectShells")(
      (projects: ReadonlyArray<OrchestrationProjectShell>) =>
        Effect.forEach(
          projects,
          (project) =>
            // Use immediately available enrichment only. Awaiting git-backed
            // identity resolution can exceed the client shell-snapshot budget
            // (ProcessRunner allows probes up to one minute). Background workers
            // plus the WS enrichment subscription fill in repositoryIdentity.
            projectEnrichment.getAvailable(project.workspaceRoot).pipe(
              Effect.map((enrichment) => ({
                ...project,
                repositoryIdentity: enrichment.repositoryIdentity,
              })),
            ),
          { concurrency: 16 },
        ),
    );

    const loadShellSnapshot = Effect.fn("http.orchestration.loadShellSnapshot")(
      function* (options: { readonly compactShell: boolean; readonly compactIds: boolean }) {
        const base = yield* NodeSqliteClient.withReadSnapshot(sql)(
          Effect.gen(function* () {
            const threads = yield* threadManagement.getShellSnapshot({ location: "active" });
            return buildActiveShellSnapshot({
              projects: yield* projectStore.listShells(),
              threads,
              snapshotSequence: yield* applicationEvents.latestApplicationSequence,
            });
          }),
        );
        const projects = yield* enrichProjectShells(base.projects);
        return {
          ...base,
          projects,
          ...(options.compactShell ? { compactShell: true as const } : {}),
          ...(options.compactIds ? { idTable: true as const } : {}),
        };
      },
    );

    const loadThreadSnapshot = Effect.fn("http.orchestration.loadThreadSnapshot")(function* (
      threadId: Parameters<typeof threadManagement.getThreadSnapshot>[0],
      failureReason:
        | "orchestration_thread_snapshot_failed"
        | "orchestration_thread_bounded_snapshot_failed"
        | "orchestration_thread_history_failed",
    ) {
      return yield* threadManagement.getThreadSnapshot(threadId).pipe(
        Effect.map((snapshot) => ({
          ...snapshot,
          projection: projectThreadProjectionForWire(snapshot.projection),
        })),
        Effect.catch(
          Effect.fnUntraced(function* (error) {
            if (isThreadNotFound(error)) {
              return yield* failEnvironmentNotFound("thread_not_found");
            }
            return yield* failEnvironmentInternal(failureReason, error);
          }),
        ),
      );
    });

    const loadThreadSnapshotWindow = Effect.fn("http.orchestration.loadThreadSnapshotWindow")(
      function* (
        threadId: Parameters<typeof threadManagement.getThreadSnapshot>[0],
        options?: {
          readonly anchorItemId?: Parameters<
            typeof threadManagement.getThreadSnapshotWindow
          >[1]["anchorItemId"];
          readonly anchorThreadId?: Parameters<
            typeof threadManagement.getThreadSnapshotWindow
          >[1]["anchorThreadId"];
          readonly rowLimit?: number;
          readonly activityMode?: "summary-v1";
          readonly compactTimeline?: boolean;
          readonly compactItemBodies?: boolean;
          readonly throughEntryId?: string;
        },
      ) {
        const anchorItemId = options?.anchorItemId;
        const throughEntryId = options?.throughEntryId;
        const olderPage = anchorItemId !== undefined || throughEntryId !== undefined;
        return yield* threadManagement
          .getThreadSnapshotWindow(threadId, {
            rowLimit:
              options?.rowLimit ??
              (olderPage
                ? OLDER_THREAD_HISTORY_SNAPSHOT_ROW_LIMIT
                : THREAD_HISTORY_SNAPSHOT_ROW_LIMIT),
            userTurnLimit: olderPage
              ? OLDER_THREAD_USER_TURN_LIMIT
              : THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
            ...(olderPage ? { maxRawTurns: OLDER_THREAD_HISTORY_PAGE_POLICY.maxRawTurns } : {}),
            ...(anchorItemId === undefined ? {} : { anchorItemId }),
            ...(options?.anchorThreadId === undefined
              ? {}
              : { anchorThreadId: options.anchorThreadId }),
            ...(options?.activityMode === undefined ? {} : { activityMode: options.activityMode }),
            ...(options?.compactTimeline === true ? { compactTimeline: true } : {}),
            ...(throughEntryId === undefined ? {} : { throughEntryId }),
          })
          .pipe(
            Effect.map((snapshot) => ({
              ...snapshot,
              projection: projectThreadProjectionForWire(snapshot.projection, {
                compactItemBodies: options?.compactItemBodies === true,
              }),
            })),
            Effect.catch(
              Effect.fnUntraced(function* (error) {
                if (isThreadNotFound(error)) {
                  return yield* failEnvironmentNotFound("thread_not_found");
                }
                return yield* failEnvironmentInternal("orchestration_thread_history_failed", error);
              }),
            ),
          );
      },
    );

    return handlers
      .handle(
        "shellSnapshot",
        Effect.fn("environment.orchestration.shellSnapshot")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* loadShellSnapshot({
            compactShell: args.query.compactShell === "1",
            compactIds: args.query.compactIds === "1",
          }).pipe(
            traceLocalHandlerWork,
            Effect.catch((cause) =>
              failEnvironmentInternal("orchestration_snapshot_failed", cause),
            ),
          );
        }),
      )
      .handle(
        "threadSnapshot",
        Effect.fn("environment.orchestration.threadSnapshot")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const snapshot = yield* loadThreadSnapshot(
            args.params.threadId,
            "orchestration_thread_snapshot_failed",
          ).pipe(traceLocalHandlerWork);
          return {
            snapshotSequence: snapshot.snapshotSequence,
            projection: snapshot.projection,
          };
        }),
      )
      .handle(
        "threadBoundedSnapshot",
        Effect.fn("environment.orchestration.threadBoundedSnapshot")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const compactItemBodies = args.query.compactItemBodies === "1";
          const snapshot = yield* loadThreadSnapshotWindow(
            args.params.threadId,
            args.query.activityMode === "summary-v1" || compactItemBodies
              ? {
                  ...(args.query.activityMode === "summary-v1"
                    ? { activityMode: args.query.activityMode }
                    : {}),
                  ...(compactItemBodies ? { compactItemBodies: true } : {}),
                }
              : undefined,
          ).pipe(traceLocalHandlerWork);
          const summarySummaries =
            args.query.activityMode === "summary-v1" &&
            snapshot.activityMode === "summary-v1" &&
            snapshot.activitySummaries !== undefined
              ? snapshot.activitySummaries
              : undefined;
          const bounded = buildBoundedThreadProjection({
            projection: snapshot.projection,
            snapshotSequence: snapshot.snapshotSequence,
            hasOlderTimelineRows: snapshot.hasOlderTimelineRows,
            ...(summarySummaries === undefined ? {} : { activitySummaries: summarySummaries }),
          });
          const compact =
            summarySummaries !== undefined
              ? {
                  activityMode: "summary-v1" as const,
                  activitySummaries: bounded.activitySummaries ?? summarySummaries,
                }
              : {};
          const payload = {
            snapshotSequence: snapshot.snapshotSequence,
            projection: bounded.projection,
            historyCursor: bounded.historyCursor,
            hasMoreHistory: bounded.hasMoreHistory,
            latestLocalTurnOrdinal: bounded.latestLocalTurnOrdinal,
            payloadBudgetExceeded: bounded.payloadBudgetExceeded,
            ...compact,
          };
          const json = yield* encodeBoundedThreadSnapshotJson(payload).pipe(
            Effect.catch((cause) => Effect.die(new HttpApiSchemaError({ kind: "Body", cause }))),
          );
          const hash = Hex.encode(
            yield* crypto.digest("SHA-256", new TextEncoder().encode(json)).pipe(Effect.orDie),
          );
          const etag = `W/"tbs-${hash.slice(0, 32)}"`;
          if (matchesIfNoneMatch(args.request.headers["if-none-match"], etag)) {
            return HttpServerResponse.empty({
              status: 304,
              headers: {
                etag,
                "cache-control": "private, no-cache",
                vary: "Accept-Encoding",
              },
            });
          }
          return HttpServerResponse.text(json, {
            contentType: "application/json",
            headers: {
              etag,
              "cache-control": "private, no-cache",
            },
          });
        }),
      )
      .handle(
        "threadActivityPage",
        Effect.fn("environment.orchestration.threadActivityPage")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const threadId = args.params.threadId;
          return yield* threadManagement.ensureLegacyTranscript(threadId).pipe(
            Effect.andThen(
              projectionStore.getThreadActivityPage({
                threadId,
                ...args.query,
              }),
            ),
            traceLocalHandlerWork,
            Effect.catch(
              Effect.fnUntraced(function* (error) {
                if (Predicate.hasProperty(error, "_tag")) {
                  if (error._tag === "ProjectionStoreInvalidActivityCursorError") {
                    return yield* failEnvironmentInvalidRequest("invalid_thread_activity_cursor");
                  }
                  if (error._tag === "ProjectionStoreInvalidActivityRequestError") {
                    return yield* failEnvironmentInvalidRequest("invalid_thread_activity_request");
                  }
                  if (
                    error._tag === "ProjectionStoreActivityNotFoundError" ||
                    error._tag === "ProjectionStoreThreadNotFoundError"
                  ) {
                    return yield* failEnvironmentNotFound("thread_not_found");
                  }
                }
                return yield* failEnvironmentInternal(
                  "orchestration_thread_activity_page_failed",
                  error,
                );
              }),
            ),
          );
        }),
      )
      .handle(
        "threadHistoryPage",
        Effect.fn("environment.orchestration.threadHistoryPage")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const cursor = args.query.cursor;
          let decodedCursor: ThreadHistoryCursorPayload | undefined;
          try {
            if (cursor !== undefined) {
              decodedCursor = decodeThreadHistoryCursor(cursor);
            }
          } catch (cause) {
            if (cause instanceof InvalidThreadHistoryCursorError) {
              return yield* failEnvironmentInvalidRequest("invalid_history_cursor");
            }
            return yield* failEnvironmentInternal("orchestration_thread_history_failed", cause);
          }

          const compactItemBodies = args.query.compactItemBodies === "1";
          if (args.query.throughEntryId !== undefined) {
            const snapshot = yield* loadThreadSnapshotWindow(args.params.threadId, {
              throughEntryId: args.query.throughEntryId,
              rowLimit: THREAD_HISTORY_PAGE_POLICY.maxItems,
              compactTimeline: true,
              ...(compactItemBodies ? { compactItemBodies: true } : {}),
            }).pipe(traceLocalHandlerWork);
            const bounded = buildBoundedThreadProjection({
              projection: snapshot.projection,
              snapshotSequence: snapshot.snapshotSequence,
              hasOlderTimelineRows: snapshot.hasOlderTimelineRows,
            });
            return {
              snapshotSequence: snapshot.snapshotSequence,
              items: bounded.projection.visibleTurnItems.map((row) => ({
                ...row,
                orderKey: {
                  sourceThreadId: row.sourceThreadId,
                  ordinal: row.item.ordinal,
                  itemId: row.sourceItemId,
                },
              })),
              nextCursor: bounded.historyCursor,
              hasMoreHistory: bounded.hasMoreHistory,
            };
          }
          if (cursor === undefined || decodedCursor === undefined) {
            return yield* failEnvironmentInvalidRequest("invalid_history_cursor");
          }

          const snapshot = yield* loadThreadSnapshotWindow(args.params.threadId, {
            anchorItemId: TurnItemId.make(decodedCursor.si),
            anchorThreadId: ThreadId.make(decodedCursor.st),
            ...(compactItemBodies ? { compactItemBodies: true } : {}),
          }).pipe(traceLocalHandlerWork);
          const pageOrError = selectHistoryPageFromCursorOrError({
            items: snapshot.projection.visibleTurnItems,
            cursor,
            snapshotSequence: snapshot.snapshotSequence,
            olderRowsBeforeItems: snapshot.hasOlderTimelineRows,
            prefix: snapshot.olderTimelinePrefix,
          });
          if (pageOrError._tag === "invalid_cursor") {
            return yield* failEnvironmentInvalidRequest("invalid_history_cursor");
          }
          if (pageOrError._tag === "error") {
            return yield* failEnvironmentInternal(
              "orchestration_thread_history_failed",
              pageOrError.cause,
            );
          }
          return {
            snapshotSequence: snapshot.snapshotSequence,
            items: pageOrError.page.items.map((row) => ({
              ...row,
              orderKey: {
                sourceThreadId: row.sourceThreadId,
                ordinal: row.item.ordinal,
                itemId: row.sourceItemId,
              },
            })),
            nextCursor: pageOrError.page.nextCursor,
            hasMoreHistory: pageOrError.page.hasMoreHistory,
            ...(pageOrError.page.hasEarlierUserMessage === true
              ? { hasEarlierUserMessage: true as const }
              : {}),
          };
        }),
      );
  }),
);
