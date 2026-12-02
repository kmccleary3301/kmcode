import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";

import * as ImportedHistory from "./importedHistory.ts";

it("creates deterministic, run-less context events for imported messages", () => {
  const threadId = ThreadId.make("thread:import:destination");
  const messages = [
    { role: "user", text: "Fix the login test.", createdAt: "2026-10-01T00:00:00.000Z" },
    {
      role: "assistant",
      text: "I will inspect the flaky test.",
      createdAt: "2026-10-01T00:00:01.000Z",
    },
    { role: "reasoning", text: "Check the retry path.", createdAt: "2026-10-01T00:00:02.000Z" },
  ] as const;
  const events = messages.flatMap((message, index) =>
    ImportedHistory.importedMessageEvents({
      prefix: "thread-import:v1",
      threadId,
      index,
      message,
    }),
  );

  assert.deepEqual(
    events.map((event) => event.type),
    [
      "message.updated",
      "turn-item.updated",
      "message.updated",
      "turn-item.updated",
      "turn-item.updated",
    ],
  );
  const userMessage = events[0];
  assert.equal(userMessage?.type, "message.updated");
  if (userMessage?.type !== "message.updated") return;
  assert.equal(userMessage.payload.role, "user");
  assert.equal(userMessage.payload.runId, null);
  assert.equal(userMessage.payload.text, "Fix the login test.");

  const reasoning = events.at(-1);
  assert.equal(reasoning?.type, "turn-item.updated");
  if (reasoning?.type !== "turn-item.updated") return;
  assert.equal(reasoning.payload.type, "reasoning");
  assert.equal(reasoning.payload.runId, null);
  assert.equal(reasoning.payload.status, "completed");
});
