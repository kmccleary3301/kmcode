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

function setup(viewHeight: number) {
  document.documentElement.style.setProperty("--t3-reduced-motion", "0");
  const view = document.createElement("div");
  view.style.height = `${viewHeight}px`;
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
  return {
    view,
    list,
    cells,
    show,
    [Symbol.dispose]() {
      view.remove();
      document.documentElement.style.removeProperty("--t3-reduced-motion");
    },
  };
}

it("shows what unfolds as the next row clears it, and takes it away before that row is back", () => {
  using page = setup(600);
  const { view, list, cells, show } = page;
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
});

it("keeps the rows that leave the view apart on their way out", () => {
  using page = setup(ROW * 8);
  const { view, list, cells, show } = page;
  show(["a", "b", "c", "d"]);
  const next = ["a", "b", "c", "d"].flatMap((id) => [
    id,
    ...Array.from({ length: 12 }, (_, index) => `${id}${index}`),
  ]);
  foldRows(list, view, () => show(next));
  const ends = ["b", "c", "d"].map((id) => {
    const row = cells.get(id)!;
    for (const move of row.getAnimations()) {
      move.pause();
      move.currentTime = Number(move.effect!.getTiming().duration) - 0.01;
    }
    return Math.round(row.getBoundingClientRect().top - view.getBoundingClientRect().top);
  });
  expect(ends).toEqual([ROW * 8, ROW * 9, ROW * 10]);
});
