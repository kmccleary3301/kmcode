import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { commitPage, installPageTransitions } from "./pageTransitions";

function workspace() {
  return (
    <>
      <div data-thread-item="">
        <button data-sidebar-row="first">First</button>
        <button data-sidebar-row="middle" aria-current="page">
          Middle
        </button>
        <button data-sidebar-row="last">Last</button>
      </div>
      <main data-slot="sidebar-inset" data-thread-page="server">
        <div data-chat-column="">
          <header />
          <div data-assistant-citation-viewport="">
            <div className="messages-timeline-scroll">
              <div>
                <div style={{ opacity: 1 }}>
                  <div data-timeline-row-id="message">
                    <div data-t3-surface="timeline-status" data-t3-part="timeline-status" />
                  </div>
                </div>
              </div>
            </div>
          </div>
          <footer />
        </div>
      </main>
    </>
  );
}

async function setup(smooth = true) {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(await render(workspace(), { router: "/env/middle" }));
  const router = screen.router!;
  const doc = screen.container.ownerDocument;
  stack.defer(installPageTransitions(doc, router, smooth));
  const navigate = async (row: string, detail = 1) => {
    const target = screen.container.querySelector(`[data-sidebar-row="${row}"]`)!;
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    await router.navigate({ href: `/env/${row}` });
    const { pathname, state } = router.state.location;
    const disconnect = commitPage(doc, pathname, state.__TSR_key);
    if (disconnect) resources.defer(disconnect);
  };
  const plane =
    screen.container.querySelector<HTMLElement>("[data-timeline-row-id]")!.parentElement!;
  const effects = () => plane.getAnimations().filter((effect) => effect.id === "page-change");
  const resources = stack.move();
  return {
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
    navigate,
    effects,
    plane,
    viewport: screen.container.querySelector<HTMLElement>("[data-assistant-citation-viewport]")!,
    scroll: screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!,
  };
}

it("settles in sidebar order and keeps the same running effect through an interruption", async () => {
  await using screen = await setup();
  await screen.navigate("first");
  const up = screen.effects()[0]!;
  expect((up.effect as KeyframeEffect).getKeyframes()[0]?.transform).toBe("translateY(-8px)");
  up.currentTime = 60;
  await screen.navigate("last");
  expect(screen.effects()).toEqual([up]);
  expect(Number(up.currentTime)).toBeGreaterThanOrEqual(60);
  expect(screen.scroll.getAnimations()).toHaveLength(0);
  up.finish();
  await screen.navigate("middle", 0);
  expect(screen.effects()).toHaveLength(0);
  await screen.navigate("last");
  const down = screen.effects()[0]!;
  expect((down.effect as KeyframeEffect).getKeyframes()[0]?.transform).toBe("translateY(8px)");
  await screen.navigate("first", 0);
  expect(screen.effects()).toHaveLength(0);
});

it("keeps a placeholder through measurement and restore, then reveals once without a blank frame", async () => {
  await using screen = await setup();
  const covered = () => getComputedStyle(screen.viewport, "::after").content !== "none";
  screen.viewport.dataset.timelineLoading = "true";
  await screen.navigate("first");
  expect(covered()).toBe(true);
  screen.plane.style.opacity = "0";
  delete screen.viewport.dataset.timelineLoading;
  expect(covered()).toBe(true);
  screen.scroll.classList.add("invisible");
  screen.plane.style.opacity = "1";
  expect(covered()).toBe(true);
  expect(screen.effects()).toHaveLength(0);
  screen.scroll.classList.remove("invisible");
  await vi.waitFor(() => expect(screen.effects()).toHaveLength(1));
  expect(covered()).toBe(false);
  expect(Number(getComputedStyle(screen.plane).opacity)).toBeGreaterThanOrEqual(0.55);
  screen.effects()[0]!.finish();
  screen.plane.append(document.createElement("div"));
  await Promise.resolve();
  expect(screen.effects()).toHaveLength(0);
});

it("cancels a pending reveal on a keyboard jump", async () => {
  await using screen = await setup();
  screen.scroll.classList.add("invisible");
  await screen.navigate("first");
  await screen.navigate("last", 0);
  screen.scroll.classList.remove("invisible");
  await Promise.resolve();
  expect(screen.effects()).toHaveLength(0);
});

it("marks the row a key chose while its thread is still loading", async () => {
  await using screen = await setup();
  const item = screen.plane.ownerDocument.querySelector<HTMLElement>("[data-thread-item]")!;
  item.dataset.threadItem = "env:last";
  const marked: EventTarget[] = [];
  const observer = new MutationObserver((records) => marked.push(...records.map((r) => r.target)));
  observer.observe(item, { subtree: true, attributeFilter: ["data-page-pressed"] });
  await screen.navigate("last", 0);
  await Promise.resolve();
  observer.disconnect();
  expect(marked).toContain(item.querySelector("[data-sidebar-row]"));
  await vi.waitFor(() => expect(item.querySelector("[data-page-pressed]")).toBeNull());
});

it("cuts on Instant", async () => {
  await using screen = await setup(false);
  await screen.navigate("first");
  expect(screen.effects()).toHaveLength(0);
});

it("honors reduced motion even with Smooth selected", async () => {
  const original = window.matchMedia.bind(window);
  using _reduced = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) =>
      original(query === "(prefers-reduced-motion: reduce)" ? "all" : query),
    );
  await using screen = await setup();
  await screen.navigate("first");
  expect(screen.effects()).toHaveLength(0);
});

it("does not replay a delayed entrance after a second click replaces the pending thread", async () => {
  await using screen = await setup();
  screen.viewport.dataset.timelineLoading = "true";
  await screen.navigate("first");
  await screen.navigate("last");
  delete screen.viewport.dataset.timelineLoading;
  await Promise.resolve();
  expect(screen.effects()).toHaveLength(0);
  await screen.navigate("first");
  expect(screen.effects()).toHaveLength(1);
});

it("retargets a running animation when the old row plane is replaced", async () => {
  await using screen = await setup();
  await screen.navigate("first");
  const animation = screen.effects()[0]!;
  animation.currentTime = 75;
  const replacement = screen.plane.cloneNode(true) as HTMLElement;
  screen.plane.replaceWith(replacement);
  await screen.navigate("last");
  expect(screen.effects()).toHaveLength(0);
  expect(replacement.getAnimations()).toContain(animation);
  expect(Number(animation.currentTime)).toBeGreaterThanOrEqual(75);
});
