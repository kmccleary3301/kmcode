import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as CuaService from "./CuaService.ts";

/** When the user wrote this event's message; null for an agent's, a schedule's or a notice. */
export const userMessageSentAtMs = (event: OrchestrationV2DomainEvent): number | null => {
  if (event.type !== "message.updated") return null;
  const { role, createdBy, scheduledTaskId, notification, createdAt } = event.payload;
  return role === "user" &&
    createdBy === "user" &&
    scheduledTaskId === undefined &&
    notification === undefined
    ? DateTime.toEpochMillis(createdAt)
    : null;
};

/** Escape and Stop end computer use for every agent until the user writes again, in any thread. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const cua = yield* CuaService.CuaService;
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        const sentAtMs = userMessageSentAtMs(event);
        return sentAtMs === null ? Effect.void : cua.onUserMessage(sentAtMs);
      }),
    );
  }),
);
