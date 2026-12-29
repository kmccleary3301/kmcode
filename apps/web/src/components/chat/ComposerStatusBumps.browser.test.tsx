import "~/index.css";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
  type PullRequestDetail,
} from "@t3tools/contracts";
import {
  CircleDashedIcon,
  ClockIcon,
  GitBranchIcon,
  TargetIcon,
  TerminalIcon,
  UsersIcon,
} from "lucide-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerStatusBumps, ComposerStatusDock } from "./ComposerStatusBumps";
import { ComposerSurface, composerMainSurfaceClassName } from "./ComposerSurface";
import { PullRequestChecksDockContent } from "./PullRequestChecksDock";
import { ThreadNowTabs, type ThreadNowItem } from "./ThreadNow";
import type { NativeTodoPlan } from "./todoPlan";

it("shows the active todo list and exposes the current goal action", async () => {
  const todoPlan: NativeTodoPlan = {
    key: "todo-plan",
    kind: "flat",
    tasks: [
      { content: "Run the checks", status: "current" },
      { content: "Merge the result", status: "blocked", blocker: "Waiting for $x^2$" },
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
        forceStopBump={null}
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
  expect(todoDialog.element().querySelector("msup")?.textContent).toBe("x2");

  await page.getByRole("button", { name: /To-dos:/ }).click();
  await page.getByRole("button", { name: /Goal status:/ }).click();
  await page.getByRole("button", { name: "New goal" }).click();
  expect(startedGoals).toBe(1);
});

const monitoring: ThreadNowItem = {
  id: "monitoring",
  title: "Monitoring",
  icon: <CircleDashedIcon />,
  composerBackgroundWork: {
    waiting: true,
    stopAction: null,
    items: [
      {
        taskId: "review",
        kind: "subagent",
        label: "Review changes",
        activity: "a".repeat(400),
        startedAt: null,
      },
      {
        taskId: "test",
        kind: "command",
        label: "test".repeat(100),
        activity: null,
        startedAt: null,
      },
    ],
  },
};

it("keeps pending subagents and commands together and disables force stop while stopping", async () => {
  const stop = vi.fn();
  const view = (stopping: boolean) => (
    <ComposerStatusBumps
      canStartGoal={false}
      environmentId={undefined}
      threadId={null}
      forceStopBump={{ stopping, onForceStop: stop }}
      goal={null}
      todoPlan={null}
      onStartGoal={vi.fn()}
      work={monitoring}
    />
  );
  await using screen = await render(view(false));
  const show = page.getByRole("button", { name: /Monitoring: 2 tasks/ });
  await show.click();
  const dialog = page.getByRole("dialog", { name: "Background work" });
  await expect.element(dialog.getByText("Review changes")).toBeVisible();
  await expect.element(dialog.getByText("Command")).toBeVisible();
  const panel = dialog.getByRole("list").element();
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
  await show.click();
  const force = page.getByRole("button", { name: "Force stop unresponsive background run" });
  await expect.element(force.getByText("Stop unresponsive")).toBeVisible();
  await expect.element(force.getByText("Force stop")).toBeVisible();
  await force.click();
  expect(stop).toHaveBeenCalledOnce();
  await screen.rerender(view(true));
  await expect.element(force).toBeDisabled();
  await expect.element(force.getByText("Force stopping...")).toBeVisible();
});

const projectId = ProjectId.make("project");
const detail: PullRequestDetail = {
  provider: SourceControlProviderKind.make("github"),
  projectId,
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 345,
  title: "Restore composer tabs",
  body: "",
  url: "https://github.com/owner/repo/pull/345",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: Array.from({ length: 14 }, (_, i) => ({
    name: `Build ${i + 1}`,
    status: i < 10 ? "success" : "pending",
    description: null,
    url: null,
  })),
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: true,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: true, comment: true },
  },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

it("scrolls eight bumps above the checks dock and fades only edges with hidden tabs", async () => {
  const original = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(original.width, original.height),
  };
  await page.viewport(800, 600);
  const bumps = (
    <>
      <ThreadNowTabs
        goal={null}
        work={{ id: "agents", title: "Waiting on AR-501", icon: <UsersIcon /> }}
      />
      <ComposerStatusBumps
        canStartGoal
        environmentId={undefined}
        threadId={null}
        forceStopBump={{ stopping: false, onForceStop: vi.fn() }}
        goal={{
          id: "goal",
          title: "Goal paused",
          icon: <TargetIcon />,
          composerGoal: { title: "Goal paused", objective: "Ship the release", usage: null },
        }}
        todoPlan={{
          key: "tasks",
          kind: "flat",
          phases: [],
          tasks: [
            {
              content: "Review the changes and prepare the release notes for the desktop build",
              status: "current",
            },
          ],
        }}
        onStartGoal={vi.fn()}
        work={monitoring}
      />
      <ThreadNowTabs
        work={{ id: "review", title: "Waiting for review", icon: <ClockIcon /> }}
        goal={null}
      />
      <ThreadNowTabs
        work={{ id: "command", title: "Testing desktop", icon: <TerminalIcon /> }}
        goal={{ id: "branch", title: "Preparing release branch", icon: <GitBranchIcon /> }}
      />
    </>
  );
  await using screen = await render(
    <div data-testid="composer" className="w-[640px] bg-background p-6 text-foreground">
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <ComposerStatusDock bumps={bumps}>
            <ComposerBanner.Column>
              <PullRequestChecksDockContent
                threadRef={scopeThreadRef(
                  EnvironmentId.make("environment"),
                  ThreadId.make("thread"),
                )}
                reference={{ projectId, repository: detail.repository, number: detail.number }}
                detail={detail}
                refresh={vi.fn()}
                onFix={vi.fn()}
              />
            </ComposerBanner.Column>
          </ComposerStatusDock>
          <div className={composerMainSurfaceClassName()}>
            <textarea
              className="block h-24 w-full resize-none p-4 text-sm"
              aria-label="Message"
              placeholder="Ask for changes"
            />
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>,
  );

  const dock = screen.getByRole("region", { name: "Pull request #345 checks" });
  await expect.element(dock).toBeVisible();
  const viewport = screen.container.querySelector<HTMLElement>(
    '[data-composer-status-bumps] [data-slot="scroll-area-viewport"]',
  );
  if (!viewport) throw new Error("Missing composer status viewport");
  const tabs = viewport.querySelectorAll("[data-composer-status-bump]");
  expect(tabs).toHaveLength(8);
  const label = screen.getByText(/Review the changes and prepare/).element();
  expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
  await document.fonts.ready;
  await Promise.all(
    viewport
      .getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
      .map((animation) => animation.finished),
  );
  const max = viewport.scrollWidth - viewport.clientWidth;
  expect(max).toBeGreaterThan(0);
  const assertStacked = () => {
    const top = dock.element().getBoundingClientRect().top;
    for (const tab of tabs) expect(tab.getBoundingClientRect().bottom).toBeCloseTo(top, 0);
  };
  for (const [position, offset] of [
    ["left", 0],
    ["middle", Math.round(max / 2)],
    ["right", max],
  ] as const) {
    viewport.scrollLeft = offset;
    await vi.waitFor(() => {
      const style = getComputedStyle(viewport);
      expect(style.scrollbarWidth).toBe("none");
      expect(style.maskImage).toContain("linear-gradient");
      expect(parseFloat(style.getPropertyValue("--scroll-area-overflow-x-start"))).toBeCloseTo(
        offset,
        0,
      );
      expect(parseFloat(style.getPropertyValue("--scroll-area-overflow-x-end"))).toBeCloseTo(
        max - offset,
        0,
      );
    });
    assertStacked();
    if (position === "left") {
      expect(tabs.item(0).getBoundingClientRect().left).toBeCloseTo(
        viewport.getBoundingClientRect().left,
        0,
      );
    }
    if (position === "right") {
      expect(
        Math.abs(
          tabs.item(tabs.length - 1).getBoundingClientRect().right -
            viewport.getBoundingClientRect().right,
        ),
      ).toBeLessThan(1);
    }
    if (import.meta.env.VITE_CAPTURE_COMPOSER_BUMPS === "1") {
      await screen
        .getByTestId("composer")
        .screenshot({ path: `../../../../../.parity-shots/composer-bumps-scroll-${position}.png` });
    }
  }
  await dock.getByRole("button", { name: "Expand checks" }).click();
  await expect.element(dock.getByText("Build 1", { exact: true })).toBeVisible();
  assertStacked();
  await dock.getByRole("button", { name: "Collapse checks" }).click();
  await expect.element(dock.getByRole("button", { name: "Expand checks" })).toBeVisible();
  assertStacked();
});

it("keeps a fitting tab against the topmost banner or the bare input without fading either edge", async () => {
  const view = (notices: readonly string[]) => (
    <ComposerSurface.Shell className="mt-16 w-80">
      <ComposerSurface.Host>
        <ComposerStatusDock
          bumps={
            <ThreadNowTabs
              work={null}
              goal={{ id: "goal", title: "Goal paused", icon: <TargetIcon /> }}
            />
          }
        >
          <ComposerBanner.Column>
            {notices.map((notice) => (
              <ComposerBanner.Attachment key={notice}>
                <ComposerBanner.Root role="region" aria-label={notice}>
                  <ComposerBanner.Row>
                    <ComposerBanner.Content>{notice}</ComposerBanner.Content>
                  </ComposerBanner.Row>
                </ComposerBanner.Root>
              </ComposerBanner.Attachment>
            ))}
          </ComposerBanner.Column>
        </ComposerStatusDock>
        <div data-testid="input" className={composerMainSurfaceClassName()}>
          <textarea aria-label="Message" />
        </div>
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
  await using screen = await render(view([]));
  const tab = screen.container.querySelector("[data-composer-status-bump]");
  const viewport = tab?.closest('[data-slot="scroll-area-viewport"]');
  if (!tab || !viewport) throw new Error("Missing composer tab or viewport");
  await Promise.all(tab.getAnimations().map((animation) => animation.finished));
  for (const notices of [["Approval required", "Read aloud"], ["Read aloud"], []]) {
    await screen.rerender(view(notices));
    const first = notices[0];
    const edge = first ? screen.getByRole("region", { name: first }) : screen.getByTestId("input");
    expect(tab.getBoundingClientRect().bottom).toBeCloseTo(
      edge.element().getBoundingClientRect().top,
      0,
    );
    expect(viewport.scrollWidth).toBe(viewport.clientWidth);
    await vi.waitFor(() => {
      const style = getComputedStyle(viewport);
      expect(parseFloat(style.getPropertyValue("--scroll-area-overflow-x-start"))).toBe(0);
      expect(parseFloat(style.getPropertyValue("--scroll-area-overflow-x-end"))).toBe(0);
    });
  }
});

it("opens a tab from nothing where it stands, follows its text and closes it before it goes", async () => {
  const view = (work: ThreadNowItem | null) => (
    <ComposerSurface.Shell className="mt-16 w-160">
      <ComposerSurface.Host>
        <ComposerStatusDock
          bumps={
            <ThreadNowTabs
              work={work}
              goal={{ id: "goal", title: "Goal paused", icon: <TargetIcon /> }}
            />
          }
        >
          {null}
        </ComposerStatusDock>
        <textarea aria-label="Message" />
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
  await using screen = await render(view(null));
  const tab = () =>
    screen.container.querySelector<HTMLElement>('[data-composer-status-bump="review"]');
  const goal = screen.container.querySelector<HTMLElement>('[data-composer-status-bump="goal"]')!;
  const settle = () =>
    vi.waitFor(async () => {
      await Promise.all(
        [tab(), goal].flatMap((element) =>
          (element?.getAnimations() ?? []).map((animation) => animation.finished),
        ),
      );
    });
  const start = goal.getBoundingClientRect().left;

  await screen.rerender(view({ id: "review", title: "Waiting", icon: <ClockIcon /> }));
  // Its first frame holds no room, so the tab beside it has not moved yet.
  expect(tab()?.dataset.composerStatusBumpVisible).toBe("false");
  expect(goal.getBoundingClientRect().left - start).toBeLessThan(3);
  await vi.waitFor(() => expect(tab()?.dataset.composerStatusBumpVisible).toBe("true"));
  expect(
    tab()!
      .getAnimations()
      .map((animation) => (animation as CSSTransition).transitionProperty),
  ).toEqual(expect.arrayContaining(["width", "opacity"]));
  await settle();
  const short = tab()!.offsetWidth;
  expect(goal.getBoundingClientRect().left - start).toBeCloseTo(short + 4, 0);

  await screen.rerender(
    view({ id: "review", title: "Waiting for the release build", icon: <ClockIcon /> }),
  );
  await vi.waitFor(() => expect(tab()!.getAnimations().length).toBeGreaterThan(0));
  await settle();
  expect(tab()!.offsetWidth).toBeGreaterThan(short);

  await screen.rerender(view(null));
  expect(tab()?.textContent).toBe("Waiting for the release build");
  await vi.waitFor(() => expect(tab()).toBeNull());
  expect(goal.getBoundingClientRect().left).toBeCloseTo(start, 0);
});
