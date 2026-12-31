import { describe, expect, it } from "vite-plus/test";

import type { ThreadListRowStatusInput } from "@t3tools/client-runtime/state/thread-status";
import type { ThreadListRowItem } from "./threadList";
import { arrangeInboxSections } from "./thread-inbox-sections";

const row = (id: string, status = "ready", extra: object = {}) => {
  const thread = {
    hasPendingApprovals: status === "approval",
    hasPendingUserInput: status === "input",
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    runtime: null,
    blockedOnThreadWait: false,
    remoteWorking: status === "working",
    latestRun: null,
  } satisfies ThreadListRowStatusInput;
  return {
    type: "list-thread",
    key: id,
    item: { thread, ...extra },
  } as unknown as ThreadListRowItem;
};
const shelf = (kind: "working" | "snoozed" | "settled") =>
  ({ type: `list-${kind}-shelf`, key: `list-${kind}-shelf` }) as unknown as ThreadListRowItem;
const pending = { type: "list-pending", key: "pending" } as unknown as ThreadListRowItem;

const keys = (items: ReadonlyArray<ThreadListRowItem>) =>
  arrangeInboxSections(items).map((item) => item.key);

describe("arrangeInboxSections", () => {
  it("lists blocked threads, then working ones, then the rest", () => {
    expect(
      keys([
        pending,
        row("done"),
        row("approve", "approval"),
        row("read"),
        row("ask", "input"),
        shelf("working"),
        row("busy", "working"),
        shelf("settled"),
        row("old"),
      ]),
    ).toEqual([
      "list-section:unsent",
      "pending",
      "list-section:needs-you",
      "approve",
      "ask",
      "list-working-shelf",
      "busy",
      "list-section:recent",
      "done",
      "read",
      "list-settled-shelf",
      "old",
    ]);
  });

  it("adds no labels when nothing needs you and nothing is working", () => {
    const items = [row("done"), row("read"), shelf("snoozed")];
    expect(arrangeInboxSections(items)).toBe(items);
  });

  it("labels unsent tasks above project folders and plain lists", () => {
    const folder = { type: "list-project-folder", key: "folder" } as unknown as ThreadListRowItem;
    expect(keys([pending, row("done")])).toEqual(["list-section:unsent", "pending", "done"]);
    expect(keys([pending, folder])).toEqual(["list-section:unsent", "pending", "folder"]);
  });

  it("keeps a grouped thread in its group", () => {
    expect(
      keys([row("grouped", "approval", { outline: {} }), row("ask", "input"), row("done")]),
    ).toEqual(["list-section:needs-you", "ask", "list-section:recent", "grouped", "done"]);
  });
});
