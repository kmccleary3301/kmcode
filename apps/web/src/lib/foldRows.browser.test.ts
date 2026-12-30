import { expect, it } from "vite-plus/test";

import { foldRows } from "./foldRows";

const ROW = 32;

/** When each row that is new, or on its way out, starts to fade. */
const delays = (list: HTMLElement) =>
  Object.fromEntries(
    [...list.querySelectorAll<HTMLElement>("p")].flatMap((row) =>
      row
        .getAnimations()
        .filter(({ effect }) => "opacity" in (effect as KeyframeEffect).getKeyframes()[0]!)
        .map(({ effect }) => [row.textContent, effect!.getTiming().delay ?? 0] as const),
    ),
  );

it("shows what unfolds as the next row clears it, and takes it away before that row is back", () => {
  document.documentElement.style.setProperty("--t3-reduced-motion", "0");
  const view = document.createElement("div");
  view.style.height = "600px";
  const list = document.createElement("div");
  list.style.position = "relative";
  view.append(list);
  document.body.append(view);
  const cells = new Map<string, HTMLElement>();
  const show = (ids: readonly string[]) =>
    list.replaceChildren(
      ...ids.map((id) => {
        const row = cells.get(id) ?? document.createElement("p");
        cells.set(id, row);
        row.style.cssText = `margin:0;height:${ROW}px`;
        row.textContent = id;
        return row;
      }),
    );
  show(["a", "b"]);
  foldRows(list, view, () => show(["a", "a1", "a2", "a3", "a4", "b", "b1", "b2"]));
  const opening = delays(list) as Record<"a1" | "a4" | "b1" | "b2", number>;
  expect(Object.keys(opening)).toEqual(["a1", "a2", "a3", "a4", "b1", "b2"]);
  expect(opening.a4).toBeGreaterThan(opening.a1);
  expect(opening.b2).toBeGreaterThan(opening.b1);
  for (const row of cells.values()) for (const move of row.getAnimations()) move.finish();
  foldRows(list, view, () => show(["a", "b"]));
  const closing = delays(list) as Record<"a1" | "a4", number>;
  expect(closing.a1).toBeGreaterThan(closing.a4);
  view.remove();
  document.documentElement.style.removeProperty("--t3-reduced-motion");
});
