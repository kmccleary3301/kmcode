import {
  type MilestoneActor,
  type MilestoneEvent,
  MilestoneId,
  type MilestoneInputKind,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as MilestoneHub from "./MilestoneHub.ts";

const inputKind = (kind: OrchestrationV2RuntimeRequest["kind"]): MilestoneInputKind | null => {
  switch (kind) {
    case "user_input":
      return "user_input";
    case "command":
    case "file-read":
    case "file-change":
    case "permission":
      return "approval";
    default:
      return null;
  }
};

/** Publishes externally useful milestones from persisted orchestration events. */
export class OrchestrationMilestones extends Context.Service<
  OrchestrationMilestones,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/milestones/OrchestrationMilestones") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const hub = yield* MilestoneHub.MilestoneHub;
  const since = yield* DateTime.now;
  const isNew = (at: DateTime.Utc) => DateTime.isGreaterThanOrEqualTo(at, since);

  const envelope = (
    id: string,
    thread: OrchestrationV2AppThread,
    occurredAt: DateTime.Utc,
    actor: MilestoneActor,
  ) => ({
    id: MilestoneId.make(id),
    occurredAt: DateTime.formatIso(occurredAt),
    projectId: thread.projectId,
    threadId: thread.id,
    parentThreadId: thread.lineage.parentThreadId,
    actor,
    isSubagentChild: thread.lineage.relationshipToParent === "subagent",
  });

  const handle: OrchestrationMilestones["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      const out: Array<MilestoneEvent> = [];
      switch (event.type) {
        case "run.updated": {
          const run = event.payload;
          if (run.startedAt === null || run.completedAt === null || !isNew(run.completedAt)) return;
          if (
            run.status !== "completed" &&
            run.status !== "failed" &&
            run.status !== "interrupted" &&
            run.status !== "cancelled"
          ) {
            return;
          }
          const thread = yield* projections.getThread(event.threadId);
          out.push({
            ...envelope(`thread.run_settled:${run.id}`, thread, run.completedAt, {
              type: "agent",
              id: run.providerInstanceId,
            }),
            type: "thread.run_settled",
            runId: run.id,
            outcome: run.status,
          });
          break;
        }
        case "runtime-request.updated": {
          const request = event.payload;
          const kind = inputKind(request.kind);
          if (kind === null) return;
          if (request.status === "pending") {
            if (!isNew(request.createdAt)) return;
            const thread = yield* projections.getThread(event.threadId);
            out.push({
              ...envelope(`thread.needs_input:${request.id}`, thread, request.createdAt, {
                type: "agent",
              }),
              type: "thread.needs_input",
              requestId: request.id,
              kind,
            });
          } else {
            const occurredAt = request.resolvedAt ?? event.occurredAt;
            if (!isNew(occurredAt)) return;
            const thread = yield* projections.getThread(event.threadId);
            out.push({
              ...envelope(`thread.input_resolved:${request.id}`, thread, occurredAt, {
                type: request.status === "resolved" ? "user" : "system",
              }),
              type: "thread.input_resolved",
              requestId: request.id,
              kind,
              resolution: request.status,
            });
          }
          break;
        }
        case "message.updated": {
          const message = event.payload;
          const notification = message.notification;
          if (notification === undefined || !isNew(message.createdAt)) return;
          const source = notification.source;
          if (source.kind !== "monitor" || source.pullRequest === undefined) return;
          const pullRequests = [source.pullRequest, ...(source.otherPullRequests ?? [])];
          const thread = yield* projections.getThread(event.threadId);
          out.push({
            ...envelope(`pr.watch_wake:${message.id}`, thread, message.createdAt, {
              type: "system",
              label: "pull request watch",
            }),
            type: "pr.watch_wake",
            pullRequests: pullRequests.map(({ host, repository, number }) => ({
              host,
              repository,
              number,
            })),
            outcome: notification.outcome,
            summary: notification.summary,
            watchEnded: pullRequests.some((pullRequest) => pullRequest.watchEnded === true),
          });
          break;
        }
        default:
          return;
      }
      yield* Effect.forEach(out, hub.publish, { discard: true });
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("deriving a milestone failed", { threadId: event.threadId, cause }),
        ),
      ),
  );

  const start: OrchestrationMilestones["Service"]["start"] = Effect.fn(
    "OrchestrationMilestones.start",
  )(function* () {
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, handle).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration milestone stream failed", { cause }),
        ),
      ),
    );
  });

  return OrchestrationMilestones.of({ start, handle });
});

export const layer = Layer.effect(OrchestrationMilestones, make);
