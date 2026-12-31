import type { TranscriptStyle } from "@t3tools/contracts/settings";
import { StrictMode, useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { TranscriptStylePicker } from "./TranscriptStylePreview";
import { replayAt } from "./transcriptPreviewReplay";
import { advanceFollow } from "./useReplayViewport";
import { previewSession } from "./transcriptPreviewSession";

function Preview() {
  const [style, setStyle] = useState<TranscriptStyle>("minimal");
  return <TranscriptStylePicker value={style} onChange={setStyle} />;
}

it("accelerates into a burst, carries speed across new targets and comes to rest without overshoot", () => {
  const height = 480;
  let gap = height;
  let velocity = 0;
  const steps: number[] = [];
  for (let frame = 0; frame < 120; frame++) {
    if (frame === 15) gap += height;
    const next = advanceFollow(gap, velocity, height, 1 / 60);
    expect(next.by).toBeGreaterThanOrEqual(0);
    expect(next.by).toBeLessThanOrEqual(gap);
    gap -= next.by;
    velocity = next.velocity;
    steps.push(next.by);
  }
  expect(steps[0]).toBeLessThan(steps[1]!);
  expect(Math.max(...steps)).toBeLessThanOrEqual((height * 2.5) / 60);
  expect(steps[15]).toBeCloseTo(steps[14]!, 0);
  expect(steps[45]).toBeGreaterThan(steps[55]!);
  expect(gap).toBeLessThan(0.5);
  expect(velocity).toBeLessThan(1);
});

it("reveals tool output and exit status together, while prose streams", () => {
  let start = 0;
  for (const [index, { item, durationMs }] of previewSession.entries()) {
    const finish = start + durationMs;
    const mid = replayAt(start + durationMs / 2).visibleTurnItems[index]?.item;
    if (item.type === "command_execution" || item.type === "dynamic_tool") {
      if (mid?.type !== item.type) throw new Error(`Missing running ${item.type}`);
      expect(mid.status).toBe("running");
      expect(replayAt(start + durationMs / 2, 16).visibleTurnItems[index]?.item).toEqual(item);
      expect(mid.output).toBeUndefined();
      if (mid.type === "command_execution") expect(mid.exitCode).toBeUndefined();
      expect(replayAt(finish).visibleTurnItems[index]?.item).toEqual(item);
    } else if (item.type === "assistant_message" || item.type === "reasoning") {
      if (mid?.type !== item.type) throw new Error(`Missing streaming ${item.type}`);
      expect(mid.text).toBeTruthy();
      expect(mid.text).not.toBe(item.text);
      expect(item.text.startsWith(mid.text)).toBe(true);
      expect(replayAt(start + durationMs / 2, 16).visibleTurnItems[index]?.item).toEqual(mid);
    }
    start = finish;
  }
});

it("keeps a reader's position through resume and completion until they return to the end", async () => {
  await using screen = await render(<Preview />);
  await screen.getByRole("button", { name: "Terminal", exact: true }).click();
  await screen.getByRole("button", { name: "16×" }).click();
  await screen.getByRole("slider", { name: "Recording playback position" }).click();
  const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
  if (!viewport) throw new Error("Missing transcript viewport");
  const distance = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
  await expect.poll(() => viewport.scrollTop).toBeGreaterThan(300);
  await expect.poll(distance).toBeLessThanOrEqual(1);
  viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -16 }));
  viewport.scrollTop -= 16;
  const rejoin = screen.getByRole("button", { name: "Scroll to end" });
  await expect.element(rejoin).toBeVisible();
  // The virtual list can revise estimates above the viewport. Track the actual
  // line the reader sees rather than the scroll offset in that estimate.
  const bounds = viewport.getBoundingClientRect();
  const anchor = Array.from(viewport.querySelectorAll("[data-timeline-row-id]")).find((row) => {
    const box = row.getBoundingClientRect();
    return box.top >= bounds.top && box.top < bounds.bottom && box.height > 0;
  });
  if (!anchor) throw new Error("No visible row at the recording midpoint");
  const top = anchor.getBoundingClientRect().top;
  await screen.getByRole("button", { name: "Resume" }).click();
  await expect.element(screen.getByRole("button", { name: "Play preview" })).toBeVisible();
  expect(anchor.isConnected).toBe(true);
  expect(Math.abs(anchor.getBoundingClientRect().top - top)).toBeLessThanOrEqual(1);
  expect(distance()).toBeGreaterThan(viewport.clientHeight);
  await rejoin.click();
  await expect.poll(distance).toBeLessThanOrEqual(1);
});

it("renders the recorded answer as Markdown on first load and after each style change", async () => {
  await using screen = await render(
    <StrictMode>
      <Preview />
    </StrictMode>,
  );
  screen.container.style.setProperty("--font-interface", "sans-serif");
  screen.container.style.setProperty("--font-markdown", "serif");
  screen.container.style.setProperty("--font-mono", "monospace");
  screen.container.style.setProperty("--font-code", "var(--font-mono)");
  const group = screen.getByRole("group", { name: "Transcript style" });
  const styles = [
    ["minimal", "Minimal"],
    ["minimal-plus", "Minimal+"],
    ["km", "KM"],
    ["terminal", "Terminal"],
  ] as const;
  expect(
    Array.from(group.element().querySelectorAll("button"), (button) => button.textContent),
  ).toEqual(styles.map(([, label]) => label));

  for (const [style, label] of styles) {
    if (style !== "minimal") await group.getByRole("button", { name: label, exact: true }).click();
    const reply = () =>
      Array.from(
        screen.container.querySelectorAll(
          `[data-transcript-style="${style}"] [data-message-role="assistant"]`,
        ),
      ).at(-1);
    await expect
      .poll(() => reply()?.querySelector("ul > li code")?.textContent)
      .toBe("inline-flex");
    await expect
      .poll(() => reply()?.querySelector("tbody tr:last-child td:last-child")?.textContent)
      .toBe("16 passed");
    const answer = reply();
    if (!answer) throw new Error(`Missing ${style} reply`);
    expect(answer.textContent).not.toContain("|---");
    const font = (selector: string) => {
      const element = answer.querySelector(selector);
      if (!element) throw new Error(`Missing ${style} ${selector}`);
      return getComputedStyle(element).fontFamily;
    };
    expect(font("ul > li")).toBe("serif");
    expect(font("tbody td")).toBe("serif");
    expect(font("ul > li code")).toBe("monospace");
  }
});

it("rewinds the completed transcript, pauses across style changes, and seeks to the answer", async () => {
  await using screen = await render(<Preview />);
  const range = screen.getByRole("slider", { name: "Recording playback position" });
  const play = screen.getByRole("button", { name: "Play preview" });
  await play.click();
  await expect.element(screen.getByRole("button", { name: "Pause recording" })).toBeVisible();
  await expect
    .poll(() => screen.container.querySelector('[data-message-role="user"]')?.textContent)
    .toMatch(/flicker/i);
  await screen.getByRole("button", { name: "Pause recording" }).click();
  const position = range.element().getAttribute("aria-valuetext");
  await screen.getByRole("button", { name: "Terminal", exact: true }).click();
  await screen.getByRole("button", { name: "16×" }).click();
  expect(range.element().getAttribute("aria-valuetext")).toBe(position);
  expect(screen.container.querySelector('[data-message-role="assistant"] table')).toBeNull();
  await screen.getByRole("button", { name: "Resume" }).click();
  await expect
    .poll(() =>
      screen.container.querySelector(
        '[data-transcript-style="terminal"] [data-t3-part="timeline-tool-call"]',
      ),
    )
    .not.toBeNull();
  await userEvent.click(range);
  await userEvent.keyboard("{End}");
  await expect.element(play).toBeVisible();
  await expect
    .poll(
      () => screen.container.querySelector('[data-message-role="assistant"] tbody td')?.textContent,
    )
    .toBeTruthy();
  await userEvent.keyboard("{Home}");
  await expect
    .poll(() => screen.container.querySelector('[data-message-role="assistant"]'))
    .toBeNull();
  await expect.element(screen.getByRole("button", { name: "Resume" })).toBeVisible();
});
