import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { matchWords, placeWords } from "./promptWords";

const place = (id: string) => {
  const root = document.getElementById(id)!;
  return placeWords(root, root.getBoundingClientRect());
};

it("carries every word of a Markdown draft to its formatted bubble and leaves the markers", async () => {
  await using _screen = await render(
    <div style={{ font: "16px/24px sans-serif" }}>
      <p id="draft">Keep **this text** steady, then `run` it. Keep it.</p>
      <p id="bubble">
        Keep <strong>this text</strong> steady, then <code>run</code> it. Keep it.
      </p>
    </div>,
  );
  const match = matchWords(place("draft"), place("bubble"));
  expect(match.arriving).toHaveLength(0);
  expect(match.leaving).toHaveLength(6);
  // The repeated words at the end pair with the end, not with the start of the draft.
  expect(match.runs.every((run) => run.from.left >= run.to.left - 1)).toBe(true);
});

it("does not send off words that were scrolled out of the composer", async () => {
  await using _screen = await render(
    <div style={{ font: "16px/24px sans-serif", width: 400 }}>
      <div id="draft" style={{ height: 24, overflow: "hidden" }}>
        <p style={{ margin: 0 }}>hidden above</p>
        <p style={{ margin: 0 }}>still visible</p>
      </div>
      <div id="bubble">
        <p style={{ margin: 0 }}>hidden above</p>
        <p style={{ margin: 0 }}>still visible</p>
      </div>
    </div>,
  );
  document.getElementById("draft")!.scrollTop = 24;
  const match = matchWords(place("draft"), place("bubble"));
  expect(match.runs).toHaveLength(1);
  expect(match.runs[0]!.to.top).toBeGreaterThan(20);
  expect(match.arriving).toHaveLength(2);
});

it("moves a list item's bullet with its first word", async () => {
  await using _screen = await render(
    <ul id="list" style={{ paddingLeft: 24, margin: 0, font: "16px/24px sans-serif" }}>
      <li>run tests</li>
    </ul>,
  );
  const [first, second] = place("list");
  expect(first!.box.left).toBe(0);
  expect(second!.box.left).toBeGreaterThan(24);
});
