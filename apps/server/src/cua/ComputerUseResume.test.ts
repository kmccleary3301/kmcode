import { expect, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { userMessageSentAtMs } from "./ComputerUseResume.ts";

const sentAtMs = 1_800_000_000_000;
const sentAt = DateTime.makeUnsafe(sentAtMs);
const threadId = ThreadId.make("thread");

const message = (
  payload: Partial<OrchestrationV2ConversationMessage>,
): OrchestrationV2DomainEvent => ({
  id: EventId.make("event"),
  threadId,
  occurredAt: DateTime.add(sentAt, { minutes: 5 }),
  type: "message.updated",
  payload: {
    id: MessageId.make("message"),
    threadId,
    runId: null,
    nodeId: null,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    text: "Go on",
    attachments: [],
    streaming: false,
    createdAt: sentAt,
    updatedAt: sentAt,
    ...payload,
  },
});

it("counts only what the user wrote, from when they wrote it", () => {
  expect(userMessageSentAtMs(message({}))).toBe(sentAtMs);
  expect(userMessageSentAtMs(message({ createdBy: "agent" }))).toBeNull();
  expect(userMessageSentAtMs(message({ role: "assistant" }))).toBeNull();
  expect(
    userMessageSentAtMs(message({ scheduledTaskId: ScheduledTaskId.make("nightly") })),
  ).toBeNull();
});
