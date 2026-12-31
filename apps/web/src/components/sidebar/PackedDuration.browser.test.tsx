import "~/index.css";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { PackedDuration } from "./PackedDuration";

const line = (text: string) => (
  <div style={{ width: 200, display: "flex", justifyContent: "flex-end" }}>
    <span data-packed-line style={{ display: "inline-flex", gap: 4 }}>
      <span data-word>Working</span>
      <PackedDuration text={text} still />
    </span>
  </div>
);

it("keeps its end in place and slides the word off a new digit", async () => {
  await using screen = await render(line("9s"));
  const packed = screen.container.querySelector("[data-packed-line]")!;
  const word = screen.container.querySelector("[data-word]")!;
  const [end, before] = [packed.getBoundingClientRect().right, word.getBoundingClientRect().left];
  await screen.rerender(line("10s"));
  expect(packed.getBoundingClientRect().right).toBe(end);
  const [slide] = word.getAnimations();
  slide!.pause();
  slide!.currentTime = 0;
  expect(Math.abs(word.getBoundingClientRect().left - before)).toBeLessThan(0.5);
  slide!.finish();
  expect(word.getBoundingClientRect().left).toBeLessThan(before - 3);
});
