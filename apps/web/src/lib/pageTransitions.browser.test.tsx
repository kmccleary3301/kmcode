import { expect, it, vi } from "vite-plus/test";
import { fakeTimers, render } from "../../test/render";
import { enterPage, installPageTransitions, swapPages, leavePage } from "./pageTransitions";

function workspace() {
  return (
    <>
      <div data-thread-item="env:first">
        <button data-sidebar-row="first">First</button>
      </div>
      <div data-thread-item="env:middle">
        <button data-sidebar-row="middle" aria-current="page">
          Middle
        </button>
      </div>
      <div data-thread-item="env:last">
        <button data-sidebar-row="last">Last</button>
      </div>
      <main data-slot="sidebar-inset" data-thread-page="server">
        <div data-chat-column="">
          <div data-workspace-area="conversation" style={{ position: "relative", height: 200 }}>
            <div data-assistant-citation-viewport="">
              <div className="messages-timeline-scroll">
                <div>
                  <div style={{ opacity: 1 }} data-testid="plane">
                    <div data-timeline-row-id="message">
                      <div className="messages-timeline-row-frame">middle text</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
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
  const find = (selector: string) => screen.container.querySelector<HTMLElement>(selector)!;
  const plane = find('[data-testid="plane"]');
  const viewport = find("[data-assistant-citation-viewport]");
  stack.defer(installPageTransitions(doc, router, smooth));
  /** Commits a thread the way PageMotion does. A slow one has no rows yet. */
  const navigate = async (row: string, slow = false) => {
    const from = router.state.location.pathname;
    await router.navigate({ href: `/env/${row}` });
    const { pathname, state } = router.state.location;
    const left = leavePage(doc, from, pathname, state.__TSR_key);
    find(".messages-timeline-row-frame:not([data-page-ghost] *)").textContent = `${row} text`;
    viewport.toggleAttribute("data-timeline-loading", slow);
    for (const link of screen.container.querySelectorAll<HTMLElement>("[data-sidebar-row]"))
      if (link.dataset.sidebarRow === row) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    enterPage(doc, pathname, state.__TSR_key, left);
  };
  const resources = stack.move();
  return {
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
    navigate,
    ready: () => viewport.removeAttribute("data-timeline-loading"),
    root: doc.documentElement,
    fadesIn: () => plane.getAnimations().length > 0,
    copies: () =>
      Array.from(
        screen.container.querySelectorAll<HTMLElement>("[data-page-ghost]"),
        (copy) => `${copy.textContent}${copy.getAnimations().length ? "" : " held"}`,
      ),
  };
}

it("fades the thread before it out over the next one", async () => {
  await using screen = await setup();
  await screen.navigate("last");
  expect(screen.copies()).toEqual(["middle text"]);
  await screen.navigate("first");
  expect(screen.copies()).toEqual(["last text", "middle text"]);
});

it("holds the thread before it until a slow one has its rows", async () => {
  await using screen = await setup();
  await screen.navigate("last", true);
  expect(screen.copies()).toEqual(["middle text held"]);
  screen.ready();
  await vi.waitFor(() => expect(screen.copies()).toEqual(["middle text"]));
});

it("keeps the thread the reader saw when they choose again before the first choice showed", async () => {
  await using screen = await setup();
  await screen.navigate("last", true);
  await screen.navigate("first", true);
  expect(screen.copies()).toEqual(["middle text held"]);
  screen.ready();
  await vi.waitFor(() => expect(screen.copies()).toEqual(["middle text"]));
});

it("lets the reader see a thread load once it takes too long", async () => {
  using _timers = fakeTimers();
  await using screen = await setup();
  await screen.navigate("last", true);
  vi.advanceTimersByTime(600);
  expect(screen.copies()).toEqual(["middle text"]);
  screen.ready();
  await vi.waitFor(() => expect(screen.fadesIn()).toBe(true));
});

it("leaves no pane of a preview faded once it hides by itself", async () => {
  const [from, to] = [document.createElement("div"), document.createElement("div")];
  document.body.append(from, to);
  swapPages(from, to);
  from.getAnimations()[0]!.finish();
  await vi.waitFor(() => expect(from.getAnimations()).toEqual([]));
  expect(getComputedStyle(from).opacity).toBe("1");
  from.remove();
  to.remove();
});

it("cuts on Instant", async () => {
  await using screen = await setup(false);
  await screen.navigate("first");
  expect(screen.fadesIn()).toBe(false);
  expect(screen.copies()).toEqual([]);
});

it("cuts under reduced motion even with Smooth selected", async () => {
  const original = window.matchMedia.bind(window);
  using _reduced = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) =>
      original(query === "(prefers-reduced-motion: reduce)" ? "all" : query),
    );
  await using screen = await setup();
  await screen.navigate("first");
  expect(screen.fadesIn()).toBe(false);
  expect(screen.copies()).toEqual([]);
});
