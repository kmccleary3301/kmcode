import "~/index.css";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { MOTION_MS } from "~/lib/motion";
import { ComposerSurface, composerMainSurfaceClassName } from "./ComposerSurface";
import {
  composerCollapsedAtDistance,
  useComposerRestingTransition,
} from "./useComposerRestingTransition";

it("holds the current size between the two scroll thresholds", () => {
  let collapsed = false;
  expect(
    [0, 32, 32.5, 19, 30, 16.5, 16, 30, -1].map((gap) => {
      collapsed = composerCollapsedAtDistance(gap, collapsed);
      return collapsed;
    }),
  ).toEqual([false, false, true, true, true, true, false, false, false]);
});

function Composer({
  publish,
  viewport,
}: {
  publish: (height: number) => void;
  viewport?: HTMLElement;
}) {
  const ref = useComposerRestingTransition(
    "draft",
    publish,
    true,
    viewport ? () => viewport : null,
  );
  return (
    <div data-chat-composer-overlay="" style={{ position: "fixed", bottom: 0, width: 400 }}>
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <div
            ref={ref}
            data-chat-composer-main-surface=""
            className={composerMainSurfaceClassName()}
          >
            <div data-composer-edge="">
              <div />
            </div>
            <div data-chat-composer-surface="">
              <div data-chat-composer-body="" style={{ position: "relative" }}>
                <div data-t3-part="prompt-editor" style={{ height: 70 }}>
                  Draft
                </div>
              </div>
              <div
                data-chat-composer-footer=""
                style={{ display: "flex", justifyContent: "space-between", height: 40 }}
              >
                <button type="button">Attach</button>
                <button type="button">Send</button>
              </div>
            </div>
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}

// Read at the same pre-paint boundary as the hook. No wall clock sleeps or frame races.
function measured(node: Element) {
  return new Promise<void>((resolve) => {
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      resolve();
    });
    observer.observe(node);
  });
}

it("reverses from the painted edge, with a stable footer and a single layout per destination", async () => {
  const publish = vi.fn();
  await using screen = await render(<Composer publish={publish} />);
  const main = screen.container.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
  const prompt = main.querySelector<HTMLElement>('[data-t3-part="prompt-editor"]')!;
  const edge = main.querySelector<HTMLElement>("[data-composer-edge] > div")!;
  const positions = () =>
    Array.from(main.querySelectorAll("button"), (button) => {
      const { x, y } = button.getBoundingClientRect();
      return [x, y];
    });
  const seek = (time: number) => {
    for (const animation of main.getAnimations({ subtree: true })) {
      animation.pause();
      animation.currentTime = time;
    }
  };

  await measured(main);
  const original = main.getBoundingClientRect();
  const controls = positions();
  const left = prompt.getBoundingClientRect().left;
  prompt.style.height = "56px";
  await measured(main);
  seek(MOTION_MS / 6);
  const midway = edge.getBoundingClientRect().top;
  expect(midway).toBeGreaterThan(original.top);
  expect(midway).toBeLessThan(original.top + 14);
  expect(main.getBoundingClientRect().height).toBe(original.height - 14);
  expect(main.getBoundingClientRect().bottom).toBe(original.bottom);
  expect(positions()).toEqual(controls);
  expect(prompt.getBoundingClientRect().left).toBe(left);
  expect(prompt.getBoundingClientRect().top).toBeCloseTo(midway + 1, 1);

  prompt.style.height = "70px";
  await measured(main);
  seek(0);
  expect(edge.getBoundingClientRect().top).toBeCloseTo(midway, 1);
  expect(positions()).toEqual(controls);
  expect(publish.mock.calls).toEqual([[original.height - 14], [original.height]]);
  seek(MOTION_MS);
  expect(edge.getBoundingClientRect().top).toBeCloseTo(original.top, 1);
  expect(positions()).toEqual(controls);

  prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  prompt.style.height = "120px";
  await measured(main);
  expect(main.hasAttribute("data-composer-resizing")).toBe(false);
  expect(positions()).toEqual(controls);
});

it("preserves direct scroll when the list takes the new inset before resize delivery", async () => {
  const viewport = document.createElement("div");
  Object.assign(viewport.style, {
    position: "fixed",
    top: 0,
    width: "400px",
    height: "200px",
    overflow: "auto",
  });
  const row = viewport.appendChild(document.createElement("div"));
  row.dataset.timelineRoot = "";
  row.style.height = "500px";
  const space = viewport.appendChild(document.createElement("div"));
  space.dataset.timelineEndSpace = "";
  space.style.height = "100px";
  await using screen = await render(<Composer publish={vi.fn()} viewport={viewport} />);
  screen.container.append(viewport);
  const main = screen.container.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
  const prompt = main.querySelector<HTMLElement>('[data-t3-part="prompt-editor"]')!;
  const surface = main.querySelector<HTMLElement>("[data-chat-composer-surface]")!;
  await measured(main);
  viewport.scrollTop = 340;
  viewport.dispatchEvent(new Event("scroll"));
  expect(surface.hasAttribute("data-scroll-collapsed")).toBe(true);
  // A ride to the end opens the field as it sets off, however far the end still is.
  viewport.dataset.scrollingToEnd = "";
  viewport.dispatchEvent(new Event("scroll"));
  expect(surface.hasAttribute("data-scroll-collapsed")).toBe(false);
  delete viewport.dataset.scrollingToEnd;
  viewport.dispatchEvent(new Event("scroll"));
  expect(surface.hasAttribute("data-scroll-collapsed")).toBe(true);
  prompt.style.height = "56px";
  await measured(main);
  viewport.scrollTop = 400;
  viewport.dispatchEvent(new Event("scroll"));
  expect(surface.hasAttribute("data-scroll-collapsed")).toBe(false);
  const scrolled = row.getBoundingClientRect().top;
  prompt.style.height = "70px";
  space.style.height = "114px";
  viewport.scrollTop = 414;
  await measured(main);
  const [carry] = row.getAnimations();
  expect(carry).toBeDefined();
  carry!.pause();
  carry!.currentTime = 0;
  expect(row.getBoundingClientRect().top).toBe(scrolled);
  carry!.finish();
  expect(row.getBoundingClientRect().top).toBe(scrolled - 14);
});
