import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { resolveThreadRowActivity, type ThreadRowActivityInput } from "./thread-row-activity";

const AT = DateTime.makeUnsafe("2026-12-24T00:00:00.000Z");

const empty = {
  pendingRuntimeRequest: null,
  reply: null,
  lastError: null,
  goal: null,
  runningSubagentCount: 0,
} satisfies Omit<ThreadRowActivityInput, "status">;

const request = (kind: "command" | "user_input") => ({
  id: RuntimeRequestId.make("request-1"),
  kind,
  createdAt: AT,
});

it("says what a waiting thread needs, over its last reply", () => {
  expect(
    resolveThreadRowActivity({
      ...empty,
      status: "approval",
      reply: "The branch is ready.",
      pendingRuntimeRequest: request("command"),
    }),
  ).toEqual({ kind: "approval", requestKind: "command" });
  expect(
    resolveThreadRowActivity({
      ...empty,
      status: "input",
      reply: "Two names fit.",
      pendingRuntimeRequest: request("user_input"),
    }),
  ).toEqual({ kind: "question" });
});

it("shows a running thread's reply, then its goal, with the subagent count", () => {
  const running = { ...empty, status: "working", runningSubagentCount: 2 } as const;
  expect(resolveThreadRowActivity({ ...running, reply: "Checking", goal: "Ship it" })).toEqual({
    kind: "message",
    text: "Checking",
    subagentCount: 2,
  });
  expect(resolveThreadRowActivity({ ...running, goal: "Ship it" })).toEqual({
    kind: "message",
    text: "Ship it",
    subagentCount: 2,
  });
  expect(resolveThreadRowActivity({ ...empty, status: "working" })).toBeNull();
});

it("shows a finished thread's reply and a failed thread's error", () => {
  expect(resolveThreadRowActivity({ ...empty, status: "ready", reply: "All done." })).toEqual({
    kind: "message",
    text: "All done.",
    subagentCount: 0,
  });
  expect(resolveThreadRowActivity({ ...empty, status: "ready" })).toBeNull();
  expect(
    resolveThreadRowActivity({ ...empty, status: "failed", lastError: "Command exited 1" }),
  ).toEqual({ kind: "error", text: "Command exited 1" });
});
