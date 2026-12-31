import "~/index.css";
import { RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { NativeTodoPane } from "./NativeTodoPane";
import { TimelineRowActivityCtx } from "./timelineRowContext";
import { TranscriptStyleCtx } from "./transcriptStyle";
import type { NativeTodoPlan } from "./todoPlan";

const runId = RunId.make("plan-run");
const plan: NativeTodoPlan = {
  key: "snapshot",
  kind: "flat",
  tasks: [
    { content: "Clone upstream repos into isolated worktrees", status: "completed" },
    { content: "Audit upstream tool parsers and existing tests", status: "current" },
    { content: "Apply and test verl_wrapper parser hardening PR", status: "pending" },
    { content: "Apply and test vllm-smoe-amd parser hardening PR", status: "pending" },
    { content: "Open draft PRs and link them to thread", status: "pending" },
  ],
  phases: [],
};

it("summarizes only the current task and wraps the full list in narrow transcripts", async () => {
  await using screen = await render(
    <TimelineRowActivityCtx
      value={{
        isWorking: true,
        isCompacting: false,
        isRevertingCheckpoint: false,
        awaitingUser: false,
        isPreparingWorktree: false,
        providerStarting: null,
        providerStartingLabel: null,
        agent: null,
        latestRunId: runId,
        backgroundWorktreeSetup: null,
        liveAnswerPreview: null,
      }}
    >
      <div
        className="dark km-transcript bg-background p-3"
        data-transcript-style="minimal"
        style={{ width: 690, maxWidth: "100%" }}
      >
        <NativeTodoPane plan={plan} runId={runId} />
      </div>
    </TimelineRowActivityCtx>,
  );
  const header = screen.getByRole("button");
  await expect
    .element(header)
    .toHaveAccessibleName("1 of 5 to-dos Audit upstream tool parsers and existing tests");
  await header.click();
  await expect.element(header).toHaveAccessibleName("1 of 5 to-dos");
  const last = screen.getByText("Open draft PRs and link them to thread");
  await expect.element(last).toBeVisible();
  const list = screen.getByRole("list").element();
  await expect
    .poll(
      () =>
        list.getBoundingClientRect().bottom <=
        screen.getByRole("region").element().getBoundingClientRect().bottom,
    )
    .toBe(true);
  if (import.meta.env.VITE_CAPTURE_COMPOSER_BUMPS === "1") {
    await screen
      .getByRole("region")
      .screenshot({ path: "../../../../../.parity-shots/inline-todos.png" });
  }
  screen.container.style.width = "280px";
  expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
  await header.click();
  await expect.element(header).toHaveAttribute("aria-expanded", "false");
});

it("typesets task math inline and leaves code, prices and unsupported formulas literal", async () => {
  const literal =
    "Keep `q_phi`, `$y$`, q_phi.py, src/q_phi, train_model and $5-$10. Invalid: $\\frac{$";
  const mathPlan: NativeTodoPlan = {
    ...plan,
    tasks: [
      { content: "Train q_phi, then compare $x^2$ and \\(z_t\\).", status: "current" },
      { content: literal, status: "pending" },
      { content: "Check $$\\alpha$$", status: "blocked", blocker: "Waiting on \\[a+b\\]" },
    ],
  };
  await using screen = await render(<NativeTodoPane plan={mathPlan} runId={runId} />);
  const header = screen.getByRole("button");
  expect(header.element().querySelectorAll(".katex")).toHaveLength(3);
  await header.click();
  const list = screen.getByRole("list").element();
  expect(
    Array.from(list.querySelectorAll("[data-markdown-copy]"), (node) =>
      node.getAttribute("data-markdown-copy"),
    ),
  ).toEqual(["q_phi", "$x^2$", "\\(z_t\\)", "$$\\alpha$$", "\\[a+b\\]"]);
  expect(list.querySelectorAll(".katex")).toHaveLength(5);
  expect(list.querySelector(".katex-display, .katex-error")).toBeNull();
  await expect.element(screen.getByText(literal, { exact: true })).toBeVisible();
});

it("keeps duplicate phases independent and shows the reason a task is blocked", async () => {
  const phased: NativeTodoPlan = {
    key: "phases",
    kind: "phased",
    tasks: [],
    phases: [
      {
        name: "Review",
        tasks: [{ content: "Check", status: "blocked", blocker: "Waiting on approval" }],
      },
      { name: "Review", tasks: [{ content: "Check", status: "current" }] },
    ],
  };
  const cache = new Set<string>();
  const pane = <NativeTodoPane plan={phased} runId={null} disclosureCache={cache} />;
  await using screen = await render(pane);
  await screen.getByRole("button", { name: /0 of 2 to-dos/ }).click();
  const phases = screen.getByRole("button", { name: /Review/ });
  await expect.element(phases.nth(0)).toHaveAttribute("aria-expanded", "false");
  await expect.element(phases.nth(1)).toHaveAttribute("aria-expanded", "true");
  await phases.nth(0).click();
  await phases.nth(1).click();
  await screen.rerender(null);
  await screen.rerender(pane);
  await expect.element(screen.getByText("Waiting on approval")).toBeVisible();
  await expect.element(phases.nth(1)).toHaveAttribute("aria-expanded", "false");
  await screen.rerender(<TranscriptStyleCtx value="terminal">{pane}</TranscriptStyleCtx>);
  await expect.element(screen.getByText("Waiting on approval")).toBeVisible();
  expect(screen.getByRole("button").elements()).toHaveLength(0);
  expect(screen.getByText("☐", { exact: true }).elements()).toHaveLength(2);
});
