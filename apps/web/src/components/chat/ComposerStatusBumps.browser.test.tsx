import "~/index.css";
import { CircleDashedIcon, TargetIcon } from "lucide-react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerStatusBumps } from "./ComposerStatusBumps";
import type { ThreadNowItem } from "./ThreadNow";
import type { NativeTodoPlan } from "./todoPlan";

it("shows the active todo list and exposes the current goal action", async () => {
  const todoPlan: NativeTodoPlan = {
    key: "todo-plan",
    kind: "flat",
    tasks: [
      { content: "Run the checks", status: "current" },
      { content: "Merge the result", status: "blocked", blocker: "Waiting for access" },
    ],
    phases: [],
  };
  const work: ThreadNowItem = {
    id: "monitoring",
    icon: <CircleDashedIcon aria-hidden />,
    title: "Monitoring pull request",
    description: "Waiting for checks",
  };
  const goal: ThreadNowItem = {
    id: "goal",
    icon: <TargetIcon aria-hidden />,
    title: "Active goal",
    description: "Ship the release",
    composerGoal: {
      title: "Active goal",
      objective: "Ship the release",
      usage: null,
    },
  };
  let startedGoals = 0;

  await using _screen = await render(
    <div className="relative mt-32">
      <ComposerStatusBumps
        canStartGoal
        environmentId={undefined}
        threadId={null}
        goal={goal}
        onStartGoal={() => {
          startedGoals += 1;
        }}
        todoPlan={todoPlan}
        work={work}
      />
      <div aria-hidden className="h-16 rounded-xl border border-border bg-card" />
    </div>,
  );

  await expect.element(page.getByText("Monitoring pull request", { exact: false })).toBeVisible();
  await expect.element(page.getByText("0 of 2 to-dos", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /To-dos:/ }).click();
  const todoDialog = page.getByRole("dialog", { name: "Active to-dos" });
  await expect.element(todoDialog.getByText("Run the checks", { exact: true })).toBeVisible();
  await expect.element(todoDialog.getByText("Merge the result", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: /To-dos:/ }).click();
  await page.getByRole("button", { name: /Goal status:/ }).click();
  await page.getByRole("button", { name: "New goal" }).click();
  expect(startedGoals).toBe(1);
});
