import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ respond: vi.fn(), approvalsAtom: null as unknown }));

vi.mock("../../state/session", async (original) => ({
  ...(await original<object>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.respond }));
vi.mock("../../state/threads", async (original) => ({
  ...(await original<object>()),
  childThreadApprovalsAtom: () => state.approvalsAtom,
}));

import { ChildThreadApprovals } from "./ChildThreadApprovals";

function setup() {
  state.respond.mockReset();
  state.respond
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Child environment offline"))))
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  const thread = {
    environmentId: EnvironmentId.make("child-env"),
    threadId: ThreadId.make("child"),
  };
  state.approvalsAtom = Atom.make<ReadonlyArray<ChildThreadApproval>>([
    {
      thread,
      title: "Compile task",
      approval: {
        requestId: RuntimeRequestId.make("approval"),
        requestKind: "command",
        detail: "Run compiler",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
      },
    },
  ]);
  return thread;
}

it("shows a failed decision and clears the error when the user retries", async () => {
  const thread = setup();
  await using screen = await render(<ChildThreadApprovals threadRef={thread} />);
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Child environment offline");
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it("shows one of several approvals at a time and moves to the next on request", async () => {
  const thread = setup();
  const approval = (id: string, title: string): ChildThreadApproval => ({
    thread: { ...thread, threadId: ThreadId.make(id) },
    title,
    approval: {
      requestId: RuntimeRequestId.make(id),
      requestKind: "command",
      detail: `run ${id}`,
      createdAt: "2026-11-01T00:00:00.000Z",
      responseCapability: "live",
    },
  });
  state.approvalsAtom = Atom.make([approval("one", "First task"), approval("two", "Second task")]);
  await using screen = await render(<ChildThreadApprovals threadRef={thread} />);
  await expect
    .element(screen.getByRole("group", { name: "Approval from First task" }))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Second task");
  await screen.getByRole("button", { name: "Next approval" }).click();
  await expect
    .element(screen.getByRole("group", { name: "Approval from Second task" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Next approval" }).click();
  await expect
    .element(screen.getByRole("group", { name: "Approval from First task" }))
    .toBeVisible();
});
