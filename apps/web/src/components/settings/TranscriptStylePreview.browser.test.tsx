import type { TranscriptStyle } from "@t3tools/contracts/settings";
import { StrictMode, useState } from "react";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { TranscriptStylePicker } from "./TranscriptStylePreview";

function Preview() {
  const [style, setStyle] = useState<TranscriptStyle>("minimal");
  return <TranscriptStylePicker value={style} onChange={setStyle} />;
}

it("renders the assistant list and inline code on first load and after each style change", async () => {
  await using screen = await render(
    <StrictMode>
      <Preview />
    </StrictMode>,
  );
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
      screen.container.querySelector(
        `[data-transcript-style="${style}"] [data-message-role="assistant"]`,
      );
    await expect.poll(() => reply()?.querySelector("ul > li code")?.textContent).toBe("sin");
    expect(
      Array.from(reply()?.querySelectorAll("ul > li") ?? [], (item) => item.textContent),
    ).toEqual([
      "Meridians sweep with an even sin curve",
      "Back lines fade, so it reads as a sphere",
    ]);
    expect(reply()?.textContent).not.toContain("- Meridians");
  }
});
