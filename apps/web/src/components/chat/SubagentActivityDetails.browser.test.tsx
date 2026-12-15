import "~/index.css";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SubagentActivityDetails } from "./SubagentActivityDetails";

function detailsPanel(container: HTMLElement) {
  const panel = container.querySelector("[data-subagent-activity-details]");
  if (!panel) throw new Error("Subagent activity details panel did not render");
  return page.elementLocator(panel);
}

it("shows and folds live agent activity details", async () => {
  await using screen = await render(
    <SubagentActivityDetails
      active
      autoOpen={null}
      failed={false}
      prompt="Inspect the parser"
      progress="Reading parser.ts"
      result={null}
      liveContent={{ kind: "assistant", text: "Checking the edge case", truncated: false }}
    />,
  );

  const toggle = screen.getByRole("button");
  const panel = detailsPanel(screen.container);
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(panel).toHaveAttribute("data-open", "true");
  await expect.element(screen.getByText("Inspect the parser")).toBeVisible();
  await expect.element(screen.getByText("Reading parser.ts")).toBeVisible();
  await expect.element(screen.getByText("Checking the edge case")).toBeVisible();

  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(panel).toHaveAttribute("data-open", "false");
});

it("starts folded for settled work while retaining its final result", async () => {
  await using screen = await render(
    <SubagentActivityDetails
      active={false}
      autoOpen={null}
      failed={false}
      prompt="Inspect the parser"
      progress={null}
      result="Found the edge case"
      liveContent={null}
    />,
  );

  const toggle = screen.getByRole("button", { name: "Show activity details" });
  const panel = detailsPanel(screen.container);
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(panel).toHaveAttribute("data-open", "false");
  await expect.element(panel).toHaveAttribute("aria-hidden", "true");
});

it("follows the transcript style's decision until the user toggles", async () => {
  await using screen = await render(
    <SubagentActivityDetails
      active
      autoOpen={false}
      failed={false}
      prompt="Inspect the parser"
      progress="Reading parser.ts"
      result={null}
      liveContent={null}
    />,
  );

  const toggle = screen.getByRole("button");
  const panel = detailsPanel(screen.container);
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(panel).toHaveAttribute("data-open", "false");

  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(panel).toHaveAttribute("data-open", "true");
});
