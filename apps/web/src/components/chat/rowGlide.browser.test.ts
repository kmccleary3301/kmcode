import "~/index.css";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  advanceReplayScroll,
  carryTranscript,
  createRowGlide,
  holdPromptRows,
  historyCut,
} from "./rowGlide";

const ROW = 40;
const VIEW = 200;

/** A list that places its rows the way the transcript's does: absolute cells in a sized box. */
function list(ids: string[], live = true, replay = false) {
  const viewport = document.createElement("div");
  viewport.style.cssText = `position:relative;height:${VIEW}px;width:300px;overflow:auto;overflow-anchor:none`;
  const rows = document.createElement("div");
  rows.style.position = "relative";
  viewport.append(rows);
  document.body.append(viewport);
  const cells = new Map<string, HTMLElement>();
  const show = (next: string[]) => {
    for (const [id, cell] of cells)
      if (!next.includes(id)) {
        cell.remove();
        cells.delete(id);
      }
    next.forEach((id, index) => {
      let cell = cells.get(id);
      if (!cell) {
        cell = document.createElement("div");
        cell.style.cssText = `position:absolute;left:0;right:0;height:${ROW}px`;
        cell.innerHTML = `<div class="messages-timeline-row-frame"><button aria-expanded="false" data-timeline-row-id="${id}">${id}</button></div>`;
        rows.append(cell);
        cells.set(id, cell);
      }
      cell.style.top = `${index * ROW}px`;
    });
    rows.style.height = `${next.length * ROW}px`;
    viewport.scrollTop = viewport.scrollHeight;
  };
  show(ids);
  let transcript = "first";
  const stop = createRowGlide(viewport, {
    isLive: () => live,
    replay,
    transcript: () => transcript,
  });
  return {
    viewport,
    open: (id: string, next: string[]) => {
      transcript = id;
      show(next);
    },
    rows,
    cells,
    show,
    press: (id: string, detail = 1) =>
      cells
        .get(id)!
        .querySelector("button")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, detail })),
    [Symbol.dispose]: () => {
      stop();
      viewport.remove();
      document.documentElement.style.removeProperty("--t3-reduced-motion");
    },
  };
}

/** The browser has laid the last change out and told the glide, which observes from before. */
const seen = async () => {
  for (let turn = 0; turn < 2; turn++)
    await new Promise<void>((resolve) => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(document.body);
    });
};
const starts = (cell: HTMLElement, property: "translate" | "top" | "clipPath") =>
  cell
    .getAnimations()
    .filter((animation) => animation.id === "row-glide")
    .flatMap((animation) => {
      const value = (animation.effect as KeyframeEffect).getKeyframes()[0]?.[property];
      return typeof value === "string" ? [value] : [];
    })
    .at(-1);
/** How far from its place each moving row set off. A large fold moves rows with layout. */
const carried = (cells: ReadonlyMap<string, HTMLElement>) =>
  [...cells].flatMap(([id, cell]) => {
    const from = starts(cell, "translate")?.split(" ")[1] ?? starts(cell, "top");
    return from === undefined ? [] : [[id, Number.parseFloat(from)] as const];
  });
/** How much of a row's foot the rows over it hide as they set off. */
const covered = (cell: HTMLElement) =>
  Number(/([\d.]+)px\)$/.exec(starts(cell, "clipPath") ?? "")?.[1] ?? 0);
const five = ["a", "b", "c", "d", "e"];

describe("row glide", () => {
  it("lets replay follow growth but keeps the reply still when a fold clamps the scroll", async () => {
    using glided = list(five, true, true);
    await seen();
    glided.show([...five, "f"]);
    await seen();
    expect(carried(glided.cells)).toEqual([]);
    glided.show([...five.slice(1), "f"]);
    await seen();
    expect(carried(glided.cells)).toEqual([]);
  });

  it.each([false, true])(
    "uses space left by a live fold before pushing earlier rows up (replay %s)",
    async (replay) => {
      using glided = list([...five, "reply"], true, replay);
      const end = glided.viewport.appendChild(document.createElement("div"));
      end.dataset.timelineEndSpace = "";
      await seen();
      const line = glided.cells.get("b")!;
      const top = line.getBoundingClientRect().top;
      glided.show([...five.slice(0, -1), "reply"]);
      await seen();
      expect(end.offsetHeight).toBe(ROW);
      expect(glided.viewport.scrollTop).toBe(ROW);
      expect(starts(line, "translate")).toBeUndefined();
      expect(line.getBoundingClientRect().top).toBe(top);
      expect(starts(glided.cells.get("reply")!, "translate")).toBeDefined();

      glided.show([...five.slice(0, -1), "reply", "tool"]);
      await seen();
      expect(end.offsetHeight).toBe(0);
      expect(glided.viewport.scrollTop).toBe(ROW);
      expect(line.getBoundingClientRect().top).toBe(top);
    },
  );

  it("fills the space a fold left while the reader scrolls, and does not add to it", async () => {
    using glided = list([...five, "reply"]);
    const end = glided.viewport.appendChild(document.createElement("div"));
    end.dataset.timelineEndSpace = "";
    await seen();
    const rows = [...five.slice(0, -1), "reply"];
    glided.show(rows);
    await seen();
    expect(end.offsetHeight).toBe(ROW);
    for (const id of ["f", "g"]) {
      glided.viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
      rows.push(id);
      glided.show(rows);
      await seen();
      expect(end.offsetHeight).toBe(0);
    }
    expect(glided.viewport.scrollTop).toBe(2 * ROW);
  });

  it("keeps a replay advance even when a fold clamps it before the scroll event", async () => {
    using glided = list([...five, "step"], true, true);
    const end = glided.viewport.appendChild(document.createElement("div"));
    end.dataset.timelineEndSpace = "";
    glided.viewport.scrollTop = 0;
    await seen();
    advanceReplayScroll(glided.viewport, ROW);
    glided.show(five);
    await seen();
    expect(glided.viewport.scrollTop).toBe(ROW);
    expect(end.offsetHeight).toBe(ROW);
  });

  it("keeps forward travel when a fold lands between two replay frames", async () => {
    using glided = list(["old", ...five, "reply"], true, true);
    glided.viewport.scrollTop = ROW;
    await seen();
    advanceReplayScroll(glided.viewport, ROW / 2);
    const top = glided.cells.get("reply")!.getBoundingClientRect().top;
    glided.show([...five, "reply"]);
    glided.viewport.scrollTop -= 4;
    advanceReplayScroll(glided.viewport, 2);
    await seen();
    expect(glided.cells.get("reply")!.getBoundingClientRect().top).toBe(top - 2);
  });

  it("corrects a browser clamp to an undersized fold before the next paint", async () => {
    using glided = list(["old", ...five, "reply"], true, true);
    await seen();
    const reply = glided.cells.get("reply")!;
    const top = reply.getBoundingClientRect().top;
    glided.show([...five, "reply"]);
    glided.rows.style.height = `${VIEW + ROW - 4}px`;
    reply.style.display = "none";
    expect(glided.viewport.scrollTop).toBe(ROW - 4);
    reply.style.display = "";
    glided.rows.style.height = `${VIEW + ROW}px`;
    await seen();
    expect(glided.viewport.scrollTop).toBe(ROW);
    expect(reply.getBoundingClientRect().top).toBe(top);
  });

  it("carries a replay row that will enter view before a fold lands", async () => {
    using glided = list([...five, "fold", "below"], true, true);
    glided.viewport.scrollTop = 0;
    await seen();
    glided.show([...five, "below"]);
    glided.viewport.scrollTop = 0;
    await seen();
    expect(starts(glided.cells.get("below")!, "translate")).toBeDefined();
  });

  it("holds no space when nothing that was on screen is left to hold it for", async () => {
    using glided = list(Array.from({ length: 30 }, (_, index) => `step-${index}`));
    const end = glided.viewport.appendChild(document.createElement("div"));
    end.dataset.timelineEndSpace = "";
    await seen();
    glided.show(["prompt", "worked", "reply"]);
    await seen();
    expect(end.offsetHeight).toBe(0);
    expect(glided.viewport.scrollTop).toBe(0);
  });

  it("holds no space past the foot of a tall row that folds under the reader", async () => {
    using glided = list(["prompt", "steps"]);
    const steps = glided.cells.get("steps")!;
    const end = glided.viewport.appendChild(document.createElement("div"));
    end.dataset.timelineEndSpace = "";
    steps.style.height = "2000px";
    glided.rows.style.height = `${ROW + 2000}px`;
    glided.viewport.scrollTop = glided.viewport.scrollHeight;
    await seen();
    steps.style.height = `${ROW}px`;
    glided.rows.style.height = `${2 * ROW}px`;
    await seen();
    expect(end.offsetHeight).toBe(0);
    expect(glided.viewport.scrollTop).toBe(0);
  });

  it("leaves the space held in one thread behind when another opens", async () => {
    using glided = list([...five, "reply"]);
    const end = glided.viewport.appendChild(document.createElement("div"));
    end.dataset.timelineEndSpace = "";
    await seen();
    glided.show([...five.slice(0, -1), "reply"]);
    await seen();
    expect(end.offsetHeight).toBe(ROW);
    glided.open("second", ["prompt", ...five.slice(1), "answer"]);
    await seen();
    expect(end.offsetHeight).toBe(0);
    expect(carried(glided.cells)).toEqual([]);
  });

  it("releases unused space without moving a reader who scrolled up", async () => {
    using glided = list([...five, "reply"]);
    const end = glided.viewport.appendChild(document.createElement("div"));
    end.dataset.timelineEndSpace = "";
    await seen();
    glided.show([...five.slice(0, -1), "reply"]);
    await seen();
    expect(end.offsetHeight).toBe(ROW);
    glided.viewport.dispatchEvent(new WheelEvent("wheel"));
    glided.viewport.scrollTop = 0;
    await vi.waitFor(() => expect(end.offsetHeight).toBe(0));
    expect(glided.viewport.scrollTop).toBe(0);
    expect(starts(glided.cells.get("b")!, "translate")).toBeUndefined();
  });

  it("keeps the line above a new reply readable through successive arrivals", async () => {
    using glided = list(five);
    await seen();
    glided.show([...five, "step"]);
    await seen();
    glided.show([...five, "step", "reply"]);
    await seen();
    const step = glided.cells.get("step")!;
    const reply = glided.cells.get("reply")!;
    expect(covered(step)).toBe(0);
    expect(reply.getBoundingClientRect().top).toBeCloseTo(step.getBoundingClientRect().bottom, 0);
  });

  it("carries the rows a new step pushed up, from where they were", async () => {
    using glided = list(five);
    await seen();
    glided.show([...five, "f"]);
    await vi.waitFor(() =>
      expect(carried(glided.cells)).toEqual([...five, "f"].map((id) => [id, ROW])),
    );
  });

  it.each([
    [
      "the reader scrolls",
      (viewport: HTMLElement) => viewport.dispatchEvent(new WheelEvent("wheel")),
    ],
    [
      "motion is reduced",
      () => document.documentElement.style.setProperty("--t3-reduced-motion", "always-reduce"),
    ],
    [
      "the composer already carries the transcript",
      (viewport: HTMLElement) => carryTranscript(viewport, Number.POSITIVE_INFINITY),
    ],
  ])("holds still while %s", async (_, act) => {
    using glided = list(five);
    await seen();
    act(glided.viewport);
    glided.show([...five, "f"]);
    await seen();
    expect(carried(glided.cells)).toEqual([]);
  });

  it.each([[["next"]], [["next", "live-activity-row"]]])(
    "shows a heading at once where the status line stood, as %j comes in below",
    async (below) => {
      using glided = list(["a", "b", "c", "live-activity-row", "thought"]);
      await seen();
      glided.show(["a", "b", "c", "heading", "thought", ...below]);
      await vi.waitFor(() => expect(carried(glided.cells)).not.toEqual([]));
      const fades = glided.cells
        .get("heading")!
        .getAnimations()
        .filter(({ effect }) => (effect as KeyframeEffect).getKeyframes()[0]?.opacity === "0");
      expect(fades).toEqual([]);
    },
  );

  it.each([false, true])(
    "carries a wait through an insertion (already handing over %s)",
    async (handover) => {
      const wait = "live-activity-row";
      using glided = list(["ask", handover ? "step" : wait]);
      const source = glided.rows.lastElementChild!.querySelector("button")!;
      if (handover) source.innerHTML = '<span class="timeline-reply-wait">Thinking</span>';
      else source.dataset.timelineRowKind = "thinking";
      await seen();
      glided.show(["ask", "group", "plan", wait]);
      if (!handover) glided.cells.get("group")!.dataset.glide = "grow";
      const cell = glided.cells.get(wait)!;
      cell.querySelector("button")!.dataset.timelineRowKind = "thinking";
      await seen();
      expect(new Map(carried(glided.cells)).get(wait)).toBe(-2 * ROW);
      expect(getComputedStyle(glided.cells.get("group")!).clipPath).not.toBe("none");
      expect(getComputedStyle(glided.cells.get("plan")!).clipPath).not.toBe("none");
    },
  );

  it("never cuts the line above a new row the list has yet to measure", async () => {
    using glided = list(["a", "line", "sent"]);
    await seen();
    glided.show(["a", "line", "step", "sent"]);
    const step = glided.cells.get("step")!;
    step.style.top = "-10000000px";
    await seen();
    expect(new Map(carried(glided.cells)).get("sent")).toBe(-ROW);
    expect(getComputedStyle(glided.cells.get("line")!).clipPath).toBe("none");
    step.style.top = `${2 * ROW}px`;
    glided.rows.style.height = `${4 * ROW + 1}px`;
    await seen();
    expect(getComputedStyle(glided.cells.get("line")!).clipPath).toBe("none");
    expect(getComputedStyle(step).clipPath).not.toBe("none");
  });

  it("bends a move midway instead of adding another, which would leave the compositor", async () => {
    using glided = list(five);
    await seen();
    glided.show([...five, "f"]);
    await seen();
    const line = glided.cells.get("b")!;
    const moves = () => line.getAnimations().filter(({ id }) => id === "row-glide");
    const first = moves()[0]!;
    first.pause();
    first.currentTime = 140;
    const drawn = line.getBoundingClientRect().top;
    glided.show([...five, "f", "g"]);
    await seen();
    const [move, ...others] = moves();
    expect(others).toEqual([]);
    expect((move!.effect as KeyframeEffect).composite).toBe("replace");
    move!.pause();
    move!.currentTime = 0;
    expect(Math.abs(line.getBoundingClientRect().top - drawn)).toBeLessThan(0.5);
  });

  it("keeps the outgoing wait above the new block gap even with another wait queued", async () => {
    const wait = "live-activity-row";
    using glided = list(["step", wait]);
    const label = glided.cells.get(wait)!.querySelector("button")!;
    label.dataset.timelineRowKind = "thinking";
    await seen();
    const top = label.getBoundingClientRect().top;
    glided.show(["step", "reply", wait]);
    label.dataset.waits = "";
    const reply = glided.cells.get("reply")!;
    reply.style.top = `${ROW + 4}px`;
    const copy = reply.querySelector("button")!;
    copy.className = "timeline-reply-wait";
    await seen();
    expect(copy.getBoundingClientRect().top).toBe(top);
    delete label.dataset.waits;
    await seen();
    glided.show(["step", "reply"]);
    reply.style.top = `${ROW + 4}px`;
    await seen();
    expect(copy.getBoundingClientRect().top).toBe(top);
  });

  it("hands the wait's unfinished movement to its replacement", async () => {
    const wait = "live-activity-row";
    using glided = list(["ask", wait]);
    glided.cells.get(wait)!.querySelector("button")!.dataset.timelineRowKind = "thinking";
    await seen();
    glided.show(["ask", "group", "step", wait]);
    await seen();
    const moving = glided.cells.get(wait)!.getBoundingClientRect().top;
    glided.show(["ask", "group", "step", "reply"]);
    const reply = glided.cells.get("reply")!;
    reply.querySelector("button")!.innerHTML = '<span class="timeline-reply-wait">Thinking</span>';
    await seen();
    expect(starts(reply, "translate")).toBeDefined();
    expect(reply.getBoundingClientRect().top).toBeGreaterThanOrEqual(moving);
    // The steps it has not cleared yet stay under it.
    expect(getComputedStyle(glided.cells.get("step")!).clipPath).not.toBe("none");
  });

  it("keeps the last step visible while its summary takes over after a scroll clamp", async () => {
    using glided = list(["ask", "working", "first", "last", "reply", "more", "end"]);
    await seen();
    glided.show(["ask", "summary", "reply", "more", "end"]);
    const heading = glided.cells.get("summary")!.querySelector("button")!;
    heading.className = "step-row-enter";
    heading.dataset.timelineRowKind = "turn-fold";
    await seen();
    const leaving = [...glided.rows.querySelectorAll<HTMLElement>("[data-leaving]")].find(
      (cell) => cell.textContent === "last",
    );
    expect(leaving?.textContent).toBe("last");
    expect(leaving?.offsetTop).toBe(heading.parentElement!.parentElement!.offsetTop);
    expect(leaving?.getAnimations().length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(leaving?.isConnected).toBe(false));
  });

  it("opens around the row that was pressed", async () => {
    using glided = list(["a", "b", "c"], false);
    await seen();
    glided.press("a");
    glided.show(["a", "a1", "b", "c"]);
    await vi.waitFor(() =>
      expect(carried(glided.cells)).toEqual([
        ["b", -ROW],
        ["c", -ROW],
      ]),
    );
  });

  it("holds Show less through a shrink before the list measures it and a reversal", async () => {
    using glided = list(["old", ...five, "reply"], false);
    const cell = glided.cells.get("b")!;
    const footer = cell.querySelector("button")!;
    const body = document.createElement("div");
    body.style.height = "24px";
    body.dataset.glide = "shrink";
    footer.before(body);
    await seen();
    const top = footer.getBoundingClientRect().top;
    glided.press("b");
    await seen();
    // A height animation can tick before the next list measurement.
    body.style.height = "4px";
    cell.style.height = "20px";
    expect(footer.getBoundingClientRect().top).toBeCloseTo(top, 0);
    await seen();
    expect(footer.getBoundingClientRect().top).toBeCloseTo(top, 0);
    glided.press("b");
    body.dataset.glide = "grow";
    body.style.height = "24px";
    cell.style.height = "40px";
    await seen();
    expect(footer.getBoundingClientRect().top).toBeCloseTo(top, 0);
  });

  it("holds what was pressed when the space under the list shrinks as well", async () => {
    using glided = list(["old", ...five], false);
    const end = glided.viewport.appendChild(document.createElement("div"));
    end.dataset.timelineEndSpace = "";
    // The composer's own room, which goes as the press takes its focus.
    glided.viewport.style.paddingBottom = "32px";
    glided.viewport.scrollTop = glided.viewport.scrollHeight;
    await seen();
    const cell = glided.cells.get("d")!;
    const top = cell.getBoundingClientRect().top;
    glided.press("d");
    glided.viewport.style.paddingBottom = "0px";
    glided.rows.append(document.createElement("i"));
    await seen();
    expect(cell.getBoundingClientRect().top).toBeCloseTo(top, 0);
    await vi.waitFor(() => expect(glided.viewport.dataset.foldAnchored).toBeUndefined());
    expect(cell.getBoundingClientRect().top).toBeCloseTo(top, 0);
  });

  it("keeps a to-do header in place when the list follows its growing foot", async () => {
    using glided = list(["old", ...five], false);
    const cell = glided.cells.get("c")!;
    cell.dataset.drawsFoot = "";
    cell.dataset.glide = "grow";
    await seen();
    const top = cell.getBoundingClientRect().top;
    glided.press("c");
    glided.show(["old", "a", "b", "c", "tasks", "d", "e"]);
    await seen();
    expect(cell.getBoundingClientRect().top).toBe(top);
    expect(glided.cells.get("d")!.getBoundingClientRect().top).toBe(top + 2 * ROW);
  });

  it("scrolls only the part of a growing card below the visible edge", async () => {
    using glided = list(["old", ...five], false);
    const card = glided.cells.get("e")!;
    card.dataset.drawsFoot = "";
    card.dataset.glide = "grow";
    await seen();
    const top = glided.viewport.scrollTop;
    glided.press("e");
    card.style.height = `${ROW + 25}px`;
    await seen();
    expect(glided.viewport.scrollTop).toBe(top + 25);
  });

  describe("what opens under the composer", () => {
    const closed = ["old", ...five];
    const open = ["old", "a", "b", "c", "d", "d1", "d2", "e"];
    /** The row under what opened is still out of view, so the button to the end comes up over it. */
    const opened = 2 * ROW + 36;
    const edge = () => {
      const glided = list(closed, false);
      const end = glided.viewport.appendChild(document.createElement("div"));
      end.dataset.timelineEndSpace = "";
      const toggle = (detail?: number, rows = open) => {
        const button = glided.cells.get("d")!.querySelector("button")!;
        const opens = button.ariaExpanded === "false";
        glided.press("d", detail);
        button.ariaExpanded = String(opens);
        const { scrollTop } = glided.viewport;
        glided.show(opens ? rows : closed);
        glided.viewport.scrollTop = scrollTop;
      };
      return Object.assign(glided, { toggle });
    };

    it("comes up on one steady way, and goes back when it closes", async () => {
      using glided = edge();
      await seen();
      expect(glided.viewport.scrollTop).toBe(ROW);
      glided.toggle();
      await seen();
      // Every frame is a little further, from where the press left it.
      expect(glided.viewport.scrollTop).toBeLessThan(ROW + 20);
      let last = 0;
      await vi.waitFor(
        () => {
          expect(glided.viewport.scrollTop).toBeGreaterThanOrEqual(last);
          last = glided.viewport.scrollTop;
          expect(last).toBe(opened);
        },
        { interval: 8 },
      );
      await vi.waitFor(() => expect(glided.viewport.dataset.foldAnchored).toBeUndefined());
      glided.toggle();
      await vi.waitFor(() => expect(glided.viewport.scrollTop).toBe(ROW));
      await vi.waitFor(() => expect(glided.viewport.dataset.foldAnchored).toBeUndefined());
      expect(
        glided.viewport.querySelector<HTMLElement>("[data-timeline-end-space]")!.offsetHeight,
      ).toBe(0);
    });

    it("keeps the row below what opens on one way down while the page comes up", async () => {
      using glided = edge();
      await seen();
      const next = glided.cells.get("e")!;
      const top = () =>
        next.getBoundingClientRect().top - glided.viewport.getBoundingClientRect().top;
      const start = top();
      glided.toggle();
      await seen();
      let last = start;
      // Between two frames the row can be read ahead of the page.
      while (next.getAnimations().length) {
        await seen();
        expect(top()).toBeGreaterThanOrEqual(last - 1);
        last = top();
      }
      expect(last).toBeCloseTo(start + 3 * ROW - opened, 0);
    });

    it("takes the row below a long run down to the composer, however far the page comes up", async () => {
      using glided = edge();
      using page = new DisposableStack();
      const canvas = document.createElement("div");
      canvas.dataset.t3Surface = "canvas";
      document.body.append(canvas);
      page.defer(() => canvas.remove());
      const { scrollTop } = glided.viewport;
      canvas.append(glided.viewport);
      glided.viewport.scrollTop = scrollTop;
      const { top: view } = glided.viewport.getBoundingClientRect();
      const composer = document.createElement("div");
      composer.dataset.slot = "composer-host";
      composer.style.cssText = `position:fixed;top:${view + VIEW - 10}px;height:10px;width:10px`;
      composer.innerHTML = '<div data-slot="composer-shell" style="height:10px"></div>';
      canvas.append(composer);
      await seen();
      const next = glided.cells.get("e")!;
      const start = next.getBoundingClientRect().top;
      const steps = Array.from({ length: 20 }, (_, index) => `step ${index}`);
      glided.toggle(1, ["old", "a", "b", "c", "d", ...steps, "e"]);
      await seen();
      let last = start;
      await vi.waitFor(
        () => {
          const { top } = next.getBoundingClientRect();
          expect(top).toBeGreaterThanOrEqual(last - 1);
          last = top;
          expect(next.getAnimations()).toEqual([]);
        },
        { interval: 4 },
      );
      expect(glided.viewport.scrollTop).toBeGreaterThan(scrollTop + ROW);
    });

    it.each([0, 0.5])(
      "does not go on opening what a second press closes, %s of the way",
      async (progress) => {
        using glided = edge();
        await seen();
        const next = glided.cells.get("e")!;
        const above = glided.cells.get("d")!;
        const gap = () => next.getBoundingClientRect().top - above.getBoundingClientRect().top;
        glided.toggle();
        await seen();
        await vi.waitFor(() => expect(gap()).toBeGreaterThanOrEqual(ROW + 2 * ROW * progress), {
          interval: 4,
        });
        glided.toggle();
        await seen();
        let last = 3 * ROW;
        await vi.waitFor(
          () => {
            expect(gap()).toBeLessThanOrEqual(last + 1);
            last = gap();
            expect(next.getAnimations()).toEqual([]);
          },
          { interval: 4 },
        );
        expect(gap()).toBeCloseTo(ROW, 0);
      },
    );

    it.each([
      ["stayed", opened],
      ["scrolled", ROW],
      ["selects text", ROW],
    ])(
      "brings up what arrives after the press only while the reader stays, who %s",
      async (reader, scrollTop) => {
        using glided = edge();
        await seen();
        const button = glided.cells.get("d")!.querySelector("button")!;
        button.dataset.awaitsOutput = "";
        glided.toggle(1, closed);
        await vi.waitFor(() => expect(glided.viewport.dataset.foldAnchored).toBeUndefined());
        if (reader === "scrolled")
          glided.viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
        if (reader === "selects text") {
          const changed = new Promise((resolve) =>
            document.addEventListener("selectionchange", resolve, { once: true }),
          );
          document.getSelection()!.selectAllChildren(glided.cells.get("c")!);
          await changed;
        }
        delete button.dataset.awaitsOutput;
        await Promise.resolve();
        glided.show(open);
        glided.viewport.scrollTop = ROW;
        await seen();
        await vi.waitFor(() => expect(glided.viewport.dataset.foldAnchored).toBeUndefined());
        expect(glided.viewport.scrollTop).toBe(scrollTop);
      },
    );

    it("stops at a second press until the list has laid it out", async () => {
      using glided = edge();
      await seen();
      const next = glided.cells.get("e")!;
      const above = glided.cells.get("d")!;
      const gap = () => next.getBoundingClientRect().top - above.getBoundingClientRect().top;
      glided.toggle();
      await seen();
      await vi.waitFor(() => expect(gap()).toBeGreaterThan(1.5 * ROW), { interval: 4 });
      glided.press("d");
      const stopped = gap();
      for (let frame = 0; frame < 2; frame += 1) {
        await seen();
        expect(gap()).toBeCloseTo(stopped, 0);
      }
      above.querySelector("button")!.ariaExpanded = "false";
      glided.show(closed);
      await vi.waitFor(() => expect(glided.viewport.dataset.foldAnchored).toBeUndefined());
      expect(gap()).toBeCloseTo(ROW, 0);
      expect(glided.viewport.getAnimations({ subtree: true })).toEqual([]);
    });

    it.each([
      [
        "wheel",
        (cell: HTMLElement) => cell.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
      ],
      [
        "key, with what was pressed still focused",
        (cell: HTMLElement) =>
          cell
            .querySelector("button")!
            .dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true })),
      ],
    ])("stops where the reader takes over with a %s", async (_, takeOver) => {
      using glided = edge();
      await seen();
      glided.toggle();
      await vi.waitFor(() => expect(glided.viewport.scrollTop).toBeGreaterThan(ROW), {
        interval: 4,
      });
      takeOver(glided.cells.get("d")!);
      const { scrollTop } = glided.viewport;
      expect(scrollTop).toBeLessThan(2 * ROW);
      // Each of these is a drawn frame, in which the way would have gone on.
      for (let frame = 0; frame < 4; frame += 1) await seen();
      expect(glided.viewport.scrollTop).toBe(scrollTop);
    });

    it("gives a second press in the same place to the same row", async () => {
      using glided = edge();
      await seen();
      glided.toggle(1);
      await vi.waitFor(() => expect(glided.viewport.scrollTop).toBe(opened));
      const again = vi.fn();
      glided.cells.get("d")!.addEventListener("click", again);
      const other = vi.fn();
      const row = glided.cells.get("d2")!.querySelector("button")!;
      row.addEventListener("click", other);
      const click = (clientX: number) =>
        row.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, clientX }));
      click(2);
      expect(again).toHaveBeenCalledOnce();
      expect(other).not.toHaveBeenCalled();
      // It left and came back, so it points at the other row now.
      for (const clientX of [40, 2])
        document.dispatchEvent(new PointerEvent("pointermove", { clientX }));
      click(2);
      expect(again).toHaveBeenCalledOnce();
      expect(other).toHaveBeenCalledOnce();
    });
  });

  it("opens the first screen of work right under its header", async () => {
    using glided = list(["old", "header", "answer"], false);
    await seen();
    glided.press("header");
    // Measuring history also mounts the preceding turn. It must never cross the header.
    glided.show(["old", "earlier", "header", ...five, "more", "answer"]);
    await seen();
    expect(starts(glided.cells.get("earlier")!, "translate")).toBeUndefined();
    const first = glided.cells.get("a")!;
    expect(first.getBoundingClientRect().top).toBe(
      glided.cells.get("header")!.getBoundingClientRect().bottom,
    );
  });

  it("lands rows a press set in motion when motion is reduced before the next", async () => {
    using glided = list(["a", "b", "c"], false);
    await seen();
    glided.press("a");
    glided.show(["a", "a1", "b", "c"]);
    await vi.waitFor(() => expect(carried(glided.cells)).not.toEqual([]));
    document.documentElement.style.setProperty("--t3-reduced-motion", "always-reduce");
    glided.press("a");
    glided.show(["a", "b", "c"]);
    await seen();
    expect(carried(glided.cells)).toEqual([]);
  });

  it("keeps a removed detail under the closing edge until it is covered or reopened", async () => {
    using glided = list(["a", "b"], false);
    const cell = glided.cells.get("a")!;
    const trigger = cell.querySelector("button")!;
    const panel = document.createElement("div");
    panel.id = "thought-detail";
    trigger.setAttribute("aria-controls", panel.id);
    trigger.setAttribute("aria-expanded", "true");
    trigger.after(panel);
    const detail = panel.appendChild(document.createElement("div"));
    detail.textContent = "Measuring the rows";
    detail.style.height = "20px";
    await seen();
    glided.press("a");
    trigger.setAttribute("aria-expanded", "false");
    detail.remove();
    cell.style.height = "20px";
    glided.cells.get("b")!.style.top = "20px";
    glided.rows.style.height = "60px";
    await seen();
    expect(detail.isConnected).toBe(true);
    expect(panel.offsetHeight).toBe(0);
    expect(detail.closest("[inert]")).not.toBeNull();
    glided.press("a");
    expect(detail.isConnected).toBe(false);
  });

  it.each(["Enter", " "])("carries the rows under a thought opened with %j", async (key) => {
    using glided = list(["a", "b", "c"], false);
    const thought = glided.cells.get("a")!.querySelector("button")!;
    thought.outerHTML =
      '<div role="button" tabindex="0" aria-expanded="false" data-timeline-row-id="a">a</div>';
    await seen();
    glided.cells
      .get("a")!
      .querySelector("[role=button]")!
      .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    glided.show(["a", "a1", "b", "c"]);
    await vi.waitFor(() =>
      expect(new Map(carried(glided.cells))).toEqual(
        new Map([
          ["b", -ROW],
          ["c", -ROW],
        ]),
      ),
    );
  });

  it("closes over no more than is open when it is pressed again on the way", async () => {
    using glided = list(["a", "b"], false);
    const { cells } = glided;
    await seen();
    glided.press("a");
    glided.show(["a", "a1", "b"]);
    await vi.waitFor(() => expect(new Map(carried(cells)).get("b")).toBe(-ROW));
    // Still under way: "b" has not left its place, so nothing of "a1" is showing.
    for (const animation of cells.get("b")!.getAnimations()) {
      animation.pause();
      animation.currentTime = 0;
    }
    glided.press("a");
    const opened = cells.get("a1")!;
    glided.show(["a", "b"]);
    await vi.waitFor(() => expect(covered(opened)).toBe(ROW));
  });

  it("shows what comes back from above in its place while the reply comes up", async () => {
    const steps = Array.from({ length: 12 }, (_, index) => `step ${index}`);
    using glided = list(["ask", ...steps, "reply"]);
    await seen();
    glided.show(["ask", "fold", "reply"]);
    await vi.waitFor(() => expect(carried(glided.cells)).toEqual([["reply", expect.any(Number)]]));
    expect(carried(glided.cells)[0]![1]).toBeGreaterThan(0);
  });

  it("uncovers a row that grew as the ones under it make room", async () => {
    using glided = list(["a", "b", "c"], false);
    await seen();
    glided.press("a");
    glided.show(["a", "a1", "a2", "b", "c"]);
    await vi.waitFor(() => expect(new Map(carried(glided.cells)).get("b")).toBe(-2 * ROW));
    // "b" sets off from right under "a", over all of the new rows.
    expect(covered(glided.cells.get("a1")!)).toBe(ROW);
    expect(covered(glided.cells.get("a2")!)).toBe(2 * ROW);
    // The first frame holds the start. From there one clock drives the edge and what it uncovers.
    const moves = ["a1", "a2", "b"].flatMap((id) => glided.cells.get(id)!.getAnimations());
    await vi.waitFor(() => expect(moves.map((move) => move.playState)).not.toContain("paused"));
    expect(moves.length).toBeGreaterThan(2);
    expect(new Set(moves.map((move) => move.startTime)).size).toBe(1);
  });

  it("shows no more of an opened step than the list has made room for", async () => {
    using glided = list(["a", "b"], false);
    const { viewport, rows, cells } = glided;
    await seen();
    const cell = cells.get("a")!;
    const room = () => cell.style.getPropertyValue("--row-room");
    glided.press("a");
    expect(cell.dataset.carries).toBe("");
    cell.style.height = "100px";
    await seen();
    expect(room()).toBe(`${ROW}px`);
    cells.get("b")!.style.top = "100px";
    rows.style.height = `${100 + ROW}px`;
    await vi.waitFor(() => expect(room()).toBe("100px"));
    expect(new Map(carried(cells)).get("b")).toBe(ROW - 100);

    // Without the rows travelling over it, a closing step would lie on them.
    viewport.dispatchEvent(new WheelEvent("wheel"));
    cell.style.height = `${ROW}px`;
    cells.get("b")!.style.top = `${ROW}px`;
    rows.style.height = `${2 * ROW}px`;
    await vi.waitFor(() => expect(cell.dataset.carries).toBeUndefined());
  });

  it("opens a step along with the next row when the list tells its height a frame early", async () => {
    using glided = list(["a", "b"], false);
    const { rows, cells } = glided;
    await seen();
    const cell = cells.get("a")!;
    const room = () => cell.style.getPropertyValue("--row-room");
    glided.press("a");
    cell.style.height = "100px";
    rows.style.height = `${100 + ROW}px`;
    await seen();
    expect(room()).toBe(`${ROW}px`);
    cells.get("b")!.style.top = "100px";
    await vi.waitFor(() => expect(room()).toBe("100px"));
    const [reveal, travel] = [cell, cells.get("b")!].map((row) =>
      row
        .getAnimations()
        .find((animation) => animation.id === "row-glide")!
        .effect!.getTiming(),
    );
    expect(reveal!.duration).toBe(travel!.duration);
    expect(reveal!.easing).toBe(travel!.easing);
  });

  it("takes a sent message up from the queue it waited in, also as the queue's space closes", async () => {
    using glided = list(five);
    const { viewport, cells } = glided;
    const queue = document.createElement("div");
    queue.style.height = "30px";
    queue.dataset.queuedMessageId = "sent";
    const space = document.createElement("div");
    space.style.height = "60px";
    viewport.append(queue, space);
    viewport.scrollTop = viewport.scrollHeight;
    await seen();
    glided.show(["a", "b", "c", "d", "e", "e1"]);
    await seen();
    await vi.waitFor(() => expect(carried(cells)).toEqual([]));
    const from = queue.getBoundingClientRect().top;
    queue.remove();
    glided.show(["a", "b", "c", "d", "e", "e1", "sent"]);
    await vi.waitFor(() => expect(new Map(carried(cells)).has("sent")).toBe(true));
    space.remove();
    await seen();
    const [sent] = cells.get("sent")!.getAnimations();
    expect(sent).toBeDefined();
    for (const move of cells.get("sent")!.getAnimations()) {
      move.pause();
      move.currentTime = 0;
    }
    expect(Math.abs(cells.get("sent")!.getBoundingClientRect().top - from)).toBeLessThan(ROW / 2);
  });

  it("keeps a queued citation below the steps when opening a long thought", async () => {
    using glided = list(five);
    const { viewport, rows, cells } = glided;
    viewport.style.height = "740px";
    const queue = viewport.appendChild(document.createElement("ol"));
    queue.style.cssText = "position:relative;margin:0;padding:0";
    queue.innerHTML =
      '<li data-queued-message-id="next"><div data-queued-message-bubble>Quoted text</div><button>Send now</button></li>';
    const card = queue.firstElementChild!;
    await seen();
    const last = cells.get("e")!;
    glided.press("c");
    cells.get("c")!.style.height = "310px";
    cells.get("d")!.style.top = "390px";
    last.style.top = "430px";
    rows.style.height = "470px";
    await seen();

    // A second list measurement during travel must not send the card back through the steps.
    rows.style.width = "100%";
    await seen();
    expect(card.getBoundingClientRect().top).toBeCloseTo(last.getBoundingClientRect().bottom, 0);
    await vi.waitFor(() => expect(viewport.dataset.foldAnchored).toBeUndefined());
    expect(card.getBoundingClientRect().top).toBeCloseTo(last.getBoundingClientRect().bottom, 0);
  });

  it("leaves the messages that wait where they are when a row over them shrinks", async () => {
    using glided = list(five);
    const { viewport, rows, cells } = glided;
    const queue = document.createElement("div");
    queue.innerHTML = `<div data-queued-message-id="next" style="height:30px"></div>`;
    const end = document.createElement("div");
    end.dataset.timelineEndSpace = "";
    viewport.append(queue, end);
    viewport.scrollTop = viewport.scrollHeight;
    await seen();
    const from = queue.firstElementChild!.getBoundingClientRect().top;
    cells.get("e")!.style.height = `${ROW / 2}px`;
    rows.style.height = `${4.5 * ROW}px`;
    await seen();
    expect(queue.firstElementChild!.getBoundingClientRect().top).toBe(from);
  });

  it("keeps the next wait below an automatically delivered message until it lands", async () => {
    const wait = "live-activity-row";
    using glided = list(["a", "b", "c", "d", wait]);
    const { viewport, cells } = glided;
    const queue = document.createElement("div");
    queue.dataset.queuedMessageId = "sent";
    queue.style.height = "40px";
    viewport.append(queue);
    viewport.scrollTop = viewport.scrollHeight;
    await seen();
    queue.remove();
    glided.show(["a", "b", "c", "d", "sent", wait]);
    await seen();
    const label = cells.get(wait)!;
    expect(getComputedStyle(label).opacity).toBe("0");
    expect(label.getAnimations().some((move) => move.effect?.getTiming().delay === 270)).toBe(true);
    expect(getComputedStyle(cells.get("sent")!).clipPath).toBe("none");
  });

  it("never hides an agent that goes on under the status line that moves past it", async () => {
    using glided = list(["ask", "status", "agent", "thinking"]);
    await seen();
    glided.show(["ask", "fold", "agent", "reply", "status"]);
    await seen();
    const { cells } = glided;
    expect(cells.get("agent")!.style.clipPath).toBe("");
    expect(covered(cells.get("agent")!)).toBe(0);
    // It comes in under the work instead of sliding down over it.
    expect(starts(cells.get("status")!, "translate")).toBeUndefined();
    expect(getComputedStyle(cells.get("status")!).opacity).not.toBe("1");
  });

  it("fades out the steps a finished turn folds, and leaves nothing of them behind", async () => {
    using glided = list(["ask", "step 1", "step 2", "reply"]);
    await seen();
    glided.show(["ask", "fold", "reply"]);
    const leaving = () => [...glided.rows.querySelectorAll<HTMLElement>("[data-leaving]")];
    // The fold took the first step's place, so only the second one fades there.
    await vi.waitFor(() => expect(leaving().map((cell) => cell.textContent)).toEqual(["step 2"]));
    expect(leaving()[0]!.inert).toBe(true);
    expect(leaving()[0]!.querySelector("[data-timeline-row-id]")).toBeNull();
    await vi.waitFor(() => expect(leaving()).toEqual([]));
  });

  it("holds the fade of a word when a thought leaves mid-reveal", async () => {
    using glided = list(["ask", "heading", "thought", "reply"]);
    const thought = glided.cells.get("thought")!.querySelector("button")!;
    thought.innerHTML = '<span data-revealing><span class="stream-word">Done</span></span>';
    const word = thought.querySelector<HTMLElement>(".stream-word")!;
    await seen();
    word.dispatchEvent(
      new AnimationEvent("animationstart", {
        animationName: "stream-word-in",
        elapsedTime: 0.1,
      }),
    );
    glided.show(["ask", "line", "reply"]);
    await vi.waitFor(() => {
      expect(word.closest("[data-leaving]")).not.toBeNull();
      expect(getComputedStyle(word).animationPlayState).toBe("paused");
      expect(Number.parseFloat(getComputedStyle(word).animationDelay)).toBeLessThanOrEqual(-0.1);
    });
  });

  it("fades a folded thought as it was scrolled, also next to a taller line", async () => {
    using glided = list(["ask", "heading", "thought", "reply"]);
    const box = document.createElement("div");
    box.dataset.bottomStickViewport = "";
    box.style.cssText = `height:${ROW}px;overflow:auto`;
    box.innerHTML = `<div style="height:${ROW * 3}px"></div>`;
    glided.cells.get("thought")!.querySelector(".messages-timeline-row-frame")!.append(box);
    await seen();
    box.scrollTop = ROW;
    box.dispatchEvent(new Event("scroll"));
    glided.show(["ask", "line", "reply"]);
    // The line reaches a little way into where the thought began.
    glided.cells.get("reply")!.style.top = `${ROW * 2 + 4}px`;
    await vi.waitFor(() => {
      expect(box.closest("[data-leaving]")).not.toBeNull();
      expect(box.scrollTop).toBe(ROW);
    });
  });
});

it("starts a long fold that turns around from where its answer is drawn", async () => {
  const steps = Array.from({ length: 12 }, (_, index) => `step ${index}`);
  using glided = list(["a", "fold", "answer"]);
  await seen();
  const answer = glided.cells.get("answer")!;
  const fold = glided.cells.get("fold")!.querySelector("button")!;
  const settle = () => {
    for (const cell of glided.cells.values())
      for (const move of cell.getAnimations()) move.finish();
  };
  glided.press("fold");
  glided.show(["a", "fold", ...steps, "answer"]);
  await seen();
  settle();
  fold.ariaExpanded = "true";
  glided.press("fold");
  glided.show(["a", "fold", "answer"]);
  await seen();
  const [closing] = answer.getAnimations();
  closing!.pause();
  closing!.currentTime = 60;
  const drawn = answer.getBoundingClientRect().top;
  const place = drawn - glided.cells.get("fold")!.getBoundingClientRect().top;
  expect(place).toBeGreaterThan(ROW);
  fold.ariaExpanded = "false";
  glided.press("fold");
  glided.show(["a", "fold", ...steps, "answer"]);
  await seen();
  const moves = answer.getAnimations();
  expect(moves).toHaveLength(1);
  moves[0]!.pause();
  moves[0]!.currentTime = 0;
  expect(answer.getBoundingClientRect().top - fold.getBoundingClientRect().top).toBeCloseTo(
    place,
    0,
  );
});

it("holds the queue under the list until the message it gave up is there", () => {
  using glided = list(["a", "b", "c", "d", "e", "f"]);
  const { viewport } = glided;
  const queue = document.createElement("ol");
  queue.style.cssText = "margin:0;padding:0;list-style:none";
  for (const id of ["one", "two", "three"]) {
    const card = document.createElement("li");
    card.dataset.queuedMessageId = id;
    card.style.height = `${ROW}px`;
    queue.append(card);
  }
  // As the transcript's own content box: a card held past the end does not lengthen the scroll.
  const content = document.createElement("div");
  content.style.overflowY = "clip";
  content.append(glided.rows, queue);
  viewport.append(content);
  viewport.scrollTop = viewport.scrollHeight - VIEW - ROW / 2;
  const [first, second, third] = [...queue.children] as HTMLElement[];
  const tops = () => [first!, third!].map((card) => card.getBoundingClientRect().top);
  const before = tops();
  const taken = second!.getBoundingClientRect().top;
  const rows = holdPromptRows(
    viewport,
    viewport.getBoundingClientRect().bottom,
    "two",
    true,
    false,
  );
  rows.track();
  expect(viewport.scrollTop).toBe(viewport.scrollHeight - VIEW);
  expect(second!.getBoundingClientRect().top).toBeCloseTo(taken);
  expect(tops()[0]).toBeCloseTo(before[0]!);
  second!.remove();
  glided.show(["a", "b", "c", "d", "e", "f", "two"]);
  rows.track();
  expect(tops()[0]).toBeCloseTo(before[0]!);
  expect(tops()[1]).toBeCloseTo(before[1]!);
  rows.finish(false);
  expect(first!.getAnimations()).toHaveLength(0);
});

it("cuts only distant history and gives the current visual position to the first manual scroll", () => {
  expect(historyCut(210, 420)).toBe(0);
  expect(historyCut(211, 420)).toBe(211);
  expect(historyCut(241, 900)).toBe(241);
  using glided = list(["a", "b", "c", "d", "e", "f", "g"]);
  const { cells, viewport } = glided;
  viewport.scrollTop -= ROW;
  const first = cells.get("c")!;
  const top = first.getBoundingClientRect().top;
  const rows = holdPromptRows(viewport, viewport.getBoundingClientRect().bottom, "h", true);
  glided.show(["a", "b", "c", "d", "e", "f", "g", "h"]);
  rows.track();
  expect(first.getBoundingClientRect().top).toBeCloseTo(top);
  const [animation] = first.getAnimations();
  expect(animation!.effect!.getTiming().duration).toBe(240);
  for (const cell of cells.values())
    for (const move of cell.getAnimations()) move.currentTime = 120;
  expect(first.getBoundingClientRect().top).toBeCloseTo(top - ROW);
  rows.finish(true);
  expect(first.getBoundingClientRect().top).toBeCloseTo(top - ROW);
  expect(viewport.dataset.promptScroll).toBeUndefined();
});
