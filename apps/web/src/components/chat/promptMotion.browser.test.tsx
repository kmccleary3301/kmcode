import { useRef } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";
import {
  animateSubmission,
  promotePrompt,
  startPromptFlight,
  useComposerMotion,
} from "./promptMotion";

import {
  capturePromptImages,
  handOffImages,
  movePromptImages,
  promptImageAspect,
  releasePromptImages,
} from "./attachmentMotion";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  beginDelivery,
  endDelivery,
  holdPromptResponse,
  usePresentedRows,
  useSentWait,
} from "./timelineArrival";

const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function Draft() {
  return (
    <div data-t3-surface="canvas">
      <div data-testid="surface" data-chat-composer-surface="">
        <div
          className="composer-tiptap ProseMirror"
          data-composer-rich-text="true"
          data-testid="draft"
          contentEditable
          suppressContentEditableWarning
        >
          <p>
            Keep <strong>bold</strong> and <code>code</code>
          </p>
        </div>
      </div>
      <div data-message-id="outgoing" className="km-transcript" />
      <div data-message-id="follow-up" className="km-transcript" />
    </div>
  );
}

function appendBubble(container: HTMLElement, id = "outgoing", content = "Keep bold and code") {
  const bubble = document.createElement("div");
  bubble.dataset.userMessageBubble = "";
  const text = document.createElement("div");
  text.className = "user-message-markdown";
  text.textContent = content;
  bubble.append(text);
  container.querySelector(`[data-message-id="${id}"]`)!.append(bubble);
  return bubble;
}

it("hands off only the sent draft to the matching bubble and releases it on rejection", async () => {
  await using screen = await render(<Draft />);
  const surface = screen.container.querySelector<HTMLElement>('[data-testid="surface"]')!;
  const editor = screen.container.querySelector<HTMLElement>('[data-testid="draft"]')!;
  editor.focus();
  startPromptFlight(surface, "outgoing");
  editor.textContent = "Next draft";
  const bubble = appendBubble(screen.container);
  // The observer runs before paint. Inspect that commit without racing a wall-clock timeout.
  await Promise.resolve();
  const layer = document.querySelector<HTMLElement>(".prompt-flight")!;
  expect(layer.inert).toBe(true);
  const well = document.querySelector<HTMLElement>(".prompt-flight-well")!;
  expect(well.inert).toBe(true);
  expect(well.querySelector("strong")?.textContent).toBe("bold");
  expect(well.querySelector("code")?.textContent).toBe("code");
  expect(well.querySelector("[contenteditable], [data-testid]")).toBeNull();
  expect(bubble.parentElement!.hasAttribute("data-prompt-landing")).toBe(true);
  bubble.remove();
  await vi.waitFor(() => expect(layer.isConnected).toBe(false));
  expect(surface.hasAttribute("data-prompt-lift")).toBe(false);
  expect(document.activeElement).toBe(editor);
  expect(editor.textContent).toBe("Next draft");
});

it("lands two quick sends, and shows both messages and the empty composer again", async () => {
  await using screen = await render(<Draft />);
  const surface = screen.container.querySelector<HTMLElement>('[data-testid="surface"]')!;
  const editor = screen.container.querySelector<HTMLElement>('[data-testid="draft"]')!;
  startPromptFlight(surface, "outgoing");
  editor.textContent = "And test it";
  const first = appendBubble(screen.container);
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight-shell")).not.toBeNull());
  startPromptFlight(surface, "follow-up");
  editor.textContent = "";
  const second = appendBubble(screen.container, "follow-up", "And test it");
  await vi.waitFor(() => expect(document.querySelectorAll(".prompt-flight-shell")).toHaveLength(2));
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight")).toBeNull(), 3000);
  for (const bubble of [first, second]) expect(bubble.closest("[data-prompt-landing]")).toBeNull();
  expect(surface.hasAttribute("data-prompt-lift")).toBe(false);
});

it("lets the words go at the first new input while their message is still to come", async () => {
  await using screen = await render(<Draft />);
  startPromptFlight(screen.container.querySelector('[data-testid="surface"]'), "elsewhere");
  const editor = screen.container.querySelector<HTMLElement>('[data-testid="draft"]')!;
  editor.textContent = "";
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight-well")).not.toBeNull());
  editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true }));
  expect(document.querySelector(".prompt-flight-well")).toBeNull();
});

it("lets the words go when their message never shows up", async () => {
  await using screen = await render(<Draft />);
  const surface = screen.container.querySelector<HTMLElement>('[data-testid="surface"]')!;
  startPromptFlight(surface, "elsewhere");
  screen.container.querySelector('[data-testid="draft"]')!.textContent = "";
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight")).not.toBeNull());
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight")).toBeNull(), 3000);
  expect(surface.hasAttribute("data-prompt-lift")).toBe(false);
});

it("reserves one empty line through an entire early reply", async () => {
  const rows = [
    { kind: "message", id: "gate", message: { role: "user", id: "gate" } },
    { kind: "working", id: "heading" },
    { kind: "work", id: "thought" },
    { kind: "message", id: "complete", message: { role: "assistant" } },
    { kind: "message", id: "second", message: { role: "user", id: "second" } },
    { kind: "working", id: "next" },
  ] as MessagesTimelineRow[];
  function Transcript() {
    return (
      <section>
        {usePresentedRows(rows, false, "thread", null)
          .map((row) => row.id)
          .join(",")}
      </section>
    );
  }
  const land = holdPromptResponse("gate");
  const next = holdPromptResponse("second");
  await using screen = await render(<Transcript />);
  expect(screen.container.textContent).toBe("gate,landing:gate,second,landing:second");
  land();
  await vi.waitFor(() =>
    expect(screen.container.textContent).toBe(
      "gate,heading,thought,complete,second,landing:second",
    ),
  );
  next();
  await vi.waitFor(() =>
    expect(screen.container.textContent).toBe("gate,heading,thought,complete,second,next"),
  );
});

it("carries unchanged ink without scaling and clips the shell at the composer", async () => {
  await using screen = await render(<Draft />);
  const surface = screen.container.querySelector<HTMLElement>("[data-chat-composer-surface]")!;
  const viewport = document.createElement("div");
  viewport.classList.add("messages-timeline-scroll");
  surface.after(viewport);
  const editor = surface.querySelector<HTMLElement>("[contenteditable]")!;
  startPromptFlight(surface, "outgoing");
  editor.textContent = "";
  appendBubble(screen.container);
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight-shell")).not.toBeNull());
  const ink = document.querySelector<HTMLElement>(".prompt-flight-well .prompt-flight-ink")!;
  const shell = document.querySelector<HTMLElement>(".prompt-flight-shell")!;
  expect(shell.closest<HTMLElement>(".prompt-flight")!.style.clipPath).toContain("inset");
  const inkAnimations = ink.getAnimations();
  expect(inkAnimations.some((a) => a.effect!.getTiming().duration === 240)).toBe(true);
  expect(
    shell
      .getAnimations()
      .map((a) => a.effect!.getTiming().duration)
      .sort(),
  ).toEqual([150, 240]);
  expect(getComputedStyle(ink).opacity).toBe("1");
  expect(new DOMMatrix(getComputedStyle(ink).transform).a).toBe(1);
  viewport.dispatchEvent(new WheelEvent("wheel"));
  expect(ink.isConnected).toBe(false);
  expect(document.querySelector("[data-prompt-landing]")).toBeNull();
});

it("bends to a place that moved on the way, without a skip", async () => {
  await using screen = await render(<Draft />);
  const surface = screen.container.querySelector<HTMLElement>("[data-chat-composer-surface]")!;
  startPromptFlight(surface, "outgoing");
  surface.querySelector<HTMLElement>("[contenteditable]")!.textContent = "";
  const bubble = appendBubble(screen.container);
  const ink = await vi.waitFor(() => {
    const node = document.querySelector<HTMLElement>(".prompt-flight-well .prompt-flight-ink");
    const progress = node?.getAnimations()[0]?.effect!.getComputedTiming().progress ?? 0;
    expect(progress).toBeGreaterThan(0.1);
    return node!;
  });
  const flights = document.getAnimations();
  for (const animation of flights) animation.pause();
  for (const animation of flights) animation.currentTime = 120;
  const before = ink.getBoundingClientRect().top;
  const pushed = document.createElement("div");
  pushed.style.height = "40px";
  bubble.parentElement!.before(pushed);
  await Promise.resolve();
  const carrier = ink.parentElement!;
  const [bend] = carrier.getAnimations();
  bend!.pause();
  bend!.currentTime = 120;
  expect(ink.getBoundingClientRect().top).toBeCloseTo(before, 0);
  for (const animation of [...flights, bend!]) animation.currentTime = 239.99;
  expect(ink.getBoundingClientRect().top).toBeCloseTo(bubble.getBoundingClientRect().top, 0);
});

it("lands where the list scrolled its message to, which no mutation tells", async () => {
  await using screen = await render(<Draft />);
  const surface = screen.container.querySelector<HTMLElement>("[data-chat-composer-surface]")!;
  startPromptFlight(surface, "outgoing");
  surface.querySelector<HTMLElement>("[contenteditable]")!.textContent = "";
  const bubble = appendBubble(screen.container);
  const ink = await vi.waitFor(() => {
    const node = document.querySelector<HTMLElement>(".prompt-flight-well .prompt-flight-ink");
    expect(node?.getAnimations().length).toBeGreaterThan(0);
    return node!;
  });
  screen.container.style.paddingTop = "40px";
  const [bend] = await vi.waitFor(() => {
    const bends = ink.parentElement!.getAnimations();
    expect(bends).toHaveLength(1);
    return bends;
  });
  const travels = [bend!, ...ink.getAnimations()];
  for (const animation of travels) animation.pause();
  for (const animation of travels) animation.currentTime = 239.99;
  expect(ink.getBoundingClientRect().top).toBeCloseTo(bubble.getBoundingClientRect().top, 0);
});

it("moves a message in a pop-out on that window's clock, like its pictures", async () => {
  await using screen = await render(<Draft />);
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;inset:0;width:600px;height:600px";
  screen.container.append(frame);
  const child = frame.contentDocument!;
  // As the pop-out does, so that `instanceof` holds in this window.
  child.createElement = document.createElement.bind(document);
  for (const style of document.querySelectorAll('style, link[rel="stylesheet"]'))
    child.head.append(style.cloneNode(true));
  const page = screen.container.firstElementChild!.cloneNode(true) as HTMLElement;
  child.body.append(page);
  // A window tells its first size late, and a resize ends a flight.
  await new Promise<void>((sized) => {
    child.defaultView!.addEventListener("resize", () => sized(), { once: true });
  });
  startPromptFlight(page.querySelector<HTMLElement>("[data-chat-composer-surface]")!, "outgoing");
  page.querySelector<HTMLElement>("[contenteditable]")!.textContent = "";
  const bubble = document.createElement("div");
  bubble.dataset.userMessageBubble = "";
  bubble.innerHTML = '<div class="user-message-markdown">Keep bold and code</div>';
  page.querySelector('[data-message-id="outgoing"]')!.append(bubble);
  await vi.waitFor(() => expect(child.querySelector(".prompt-flight-shell")).not.toBeNull());
  const clocks = [...child.querySelectorAll(".prompt-flight, .prompt-flight-well")]
    .flatMap((layer) => layer.getAnimations({ subtree: true }))
    .map((animation) => animation.timeline);
  expect(clocks.length).toBeGreaterThan(4);
  expect(clocks.every((clock) => clock === child.timeline)).toBe(true);
  page.remove();
  await vi.waitFor(() => expect(child.querySelector(".prompt-flight")).toBeNull());
});

it("promotes the card itself on one straight clock", async () => {
  await using screen = await render(<Draft />);
  const card = document.createElement("li");
  card.innerHTML =
    '<div data-queued-message-bubble style="border:1px dashed;margin-left:48px"><p data-queued-message-text>Keep bold and code</p></div><div data-queue-actions>Send now</div>';
  screen.container.firstElementChild!.prepend(card);
  promotePrompt(card, "outgoing");
  card.remove();
  appendBubble(screen.container);
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight-shell")).not.toBeNull());
  const shell = document.querySelector<HTMLElement>(".prompt-flight-shell")!;
  expect(shell.getAnimations().map((a) => a.effect!.getTiming().duration)).toEqual([240, 240]);
  expect(
    shell.getAnimations({ subtree: true }).map((a) => a.effect!.getTiming().duration),
  ).toContain(90);
  expect(document.querySelector(".prompt-flight-well .prompt-flight-ink")?.textContent).toContain(
    "Keep bold and code",
  );
  await vi.waitFor(() => expect(shell.isConnected).toBe(false));
});

it.each([true, false])(
  "carries a draft sent with Enter to its place, queued %s",
  async (queued) => {
    await using screen = await render(<Dock />);
    const surface = screen.container.querySelector<HTMLElement>("[data-chat-composer-surface]")!;
    const editor = surface.querySelector<HTMLElement>(".ProseMirror")!;
    const send = () =>
      animateSubmission("outgoing", queued, () => startPromptFlight(surface, "outgoing"));
    editor.addEventListener("keydown", send, { once: true });
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    editor.textContent = "";
    const row = screen.container.querySelector<HTMLElement>('[data-message-id="outgoing"]')!;
    if (queued) {
      delete row.dataset.messageId;
      row.dataset.queuedMessageId = "outgoing";
      row.innerHTML =
        "<div data-queued-message-bubble><p data-queued-message-text>Keep bold and code</p></div>";
    } else appendBubble(screen.container);
    await vi.waitFor(() => expect(document.querySelector(".prompt-flight-shell")).not.toBeNull());
    expect(row.dataset.promptLanding).toBe("");
    await vi.waitFor(() => expect(document.querySelector(".prompt-flight")).toBeNull());
    expect(row.dataset.promptLanding).toBeUndefined();
  },
);

it("holds nothing while a queued card waits, and takes off from where the reader left it", async () => {
  await using screen = await render(<Draft />);
  const canvas = screen.container.firstElementChild!;
  const viewport = document.createElement("div");
  viewport.className = "messages-timeline-scroll";
  viewport.style.cssText = "height:300px;overflow-y:auto";
  viewport.innerHTML =
    '<div style="height:600px"></div><ol><li data-queued-message-id="outgoing"><div data-queued-message-bubble><p data-queued-message-text>Keep bold and code</p></div></li></ol>';
  const row = canvas.querySelector<HTMLElement>('[data-message-id="outgoing"]')!;
  viewport.firstElementChild!.after(row);
  canvas.prepend(viewport);
  viewport.scrollTop = 1000;
  const follows: boolean[] = [];
  viewport.addEventListener("follow-prompt", (event) =>
    follows.push((event as CustomEvent<{ now: boolean }>).detail.now),
  );
  const card = viewport.querySelector<HTMLElement>("li")!;
  // The browser has painted the scroll and the flight has read it.
  const laidOut = () =>
    new Promise<void>((resolve) => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(card);
    });

  const refuse = promotePrompt(card, "outgoing")!;
  viewport.scrollTop -= 40;
  const left = viewport.scrollTop;
  await laidOut();
  refuse();
  await laidOut();
  expect(viewport.scrollTop).toBe(left);
  expect(viewport.dataset.promptScroll).toBeUndefined();
  expect(follows).toEqual([false]);

  promotePrompt(card, "outgoing");
  viewport.scrollTop -= 20;
  await laidOut();
  await laidOut();
  const seen = card.querySelector("p")!.getBoundingClientRect().top;
  card.remove();
  appendBubble(screen.container);
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight-shell")).not.toBeNull());
  const ink = document.querySelector<HTMLElement>(".prompt-flight-ink")!;
  for (const animation of document.getAnimations()) {
    animation.pause();
    animation.currentTime = 0;
  }
  expect(Math.abs(ink.getBoundingClientRect().top - seen)).toBeLessThan(4);
  expect(follows).toEqual([false, false, true]);
});

const visiblePicture = ({ bitmap }: ReturnType<typeof capturePromptImages>[number]) => {
  const { left, top, width, height } = bitmap.getBoundingClientRect();
  const [y = 0, x = y] = getComputedStyle(bitmap)
    .clipPath.replace(/^inset\(| round.*$/g, "")
    .split(" ")
    .map((part) => parseFloat(part) * (width / bitmap.width));
  return { left: left + x, top: top + y, right: left + width - x, bottom: top + height - y };
};
/** At no time of their way may one picture lie over another. */
function expectApart(photos: ReturnType<typeof capturePromptImages>, layer: HTMLElement) {
  const animations = layer.getAnimations({ subtree: true });
  for (let time = 0; time < 240; time += 10) {
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = time;
    }
    const boxes = photos.map(visiblePicture);
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5,
          `${time} ms ${JSON.stringify([a, b])}`,
        ).toBe(false);
  }
  return animations;
}

it.each([
  [5, 4],
  [5, 3],
  [6, 5],
  [7, 4],
])("keeps %i pictures apart that stood %i to a row", async (count, across) => {
  await using screen = await render(<div data-chat-composer-expanded-image="true" />);
  const source = screen.container.querySelector<HTMLElement>(
    "[data-chat-composer-expanded-image]",
  )!;
  source.style.cssText = `position:absolute;top:300px;display:grid;grid-template-columns:repeat(${across},64px);gap:8px`;
  const destination = document.createElement("div");
  destination.style.cssText =
    "position:absolute;top:0;left:80px;display:grid;grid-template-columns:160px 160px;grid-auto-rows:96px;gap:1px";
  const layer = document.createElement("div");
  screen.container.append(destination, layer);
  for (let index = 0; index < count; index++) {
    const image = new Image(64, 64);
    image.src = PIXEL;
    await image.decode();
    source.append(image);
    destination.insertAdjacentHTML("beforeend", `<div data-prompt-image="server${index}"></div>`);
  }
  const photos = capturePromptImages(screen.container, "rows");
  const from = photos.map(({ source: box }) => [box.left, box.top]);
  movePromptImages(photos, destination, layer, false);
  const animations = expectApart(photos, layer);
  for (const animation of animations) animation.currentTime = 0;
  photos.map(visiblePicture).forEach(({ left, top }, index) => {
    expect(left).toBeCloseTo(from[index]![0]!, 0);
    expect(top).toBeCloseTo(from[index]![1]!, 0);
  });
  releasePromptImages("rows", photos);
});

it("leaves the list alone without motion until the server took the card", async () => {
  document.documentElement.style.setProperty("--t3-reduced-motion", "always-reduce");
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--t3-reduced-motion");
  });
  await using screen = await render(<Draft />);
  const canvas = screen.container.firstElementChild!;
  const viewport = document.createElement("div");
  viewport.className = "messages-timeline-scroll";
  viewport.innerHTML =
    '<ol><li data-queued-message-id="outgoing"><div data-queued-message-bubble><p data-queued-message-text>Keep bold and code</p></div></li></ol>';
  canvas.prepend(viewport);
  const follows: boolean[] = [];
  viewport.addEventListener("follow-prompt", (event) =>
    follows.push((event as CustomEvent<{ now: boolean }>).detail.now),
  );
  const card = viewport.querySelector<HTMLElement>("li")!;
  const row = canvas.querySelector<HTMLElement>('[data-message-id="outgoing"]')!;
  row.remove();
  promotePrompt(card, "outgoing")!();
  expect(viewport.dataset.carriedUntil).toBeUndefined();
  promotePrompt(card, "outgoing");
  viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
  card.remove();
  await Promise.resolve();
  // Refused, or the reader has scrolled since.
  expect(follows).toEqual([false, false]);
  viewport.querySelector("ol")!.append(card);
  promotePrompt(card, "outgoing");
  await Promise.resolve();
  expect(follows).toEqual([false, false, false]);
  card.remove();
  viewport.append(row);
  await Promise.resolve();
  expect(follows).toEqual([false, false, false, true]);
});

function Dock() {
  const ref = useRef<HTMLDivElement>(null);
  useComposerMotion(ref, "draft");
  return (
    <div data-t3-surface="canvas">
      <div data-message-id="outgoing" className="km-transcript" />
      <div data-slot="composer-shell" style={{ position: "fixed", bottom: 0, width: 300 }}>
        <div
          data-composer-status-bumps=""
          style={{ position: "absolute", bottom: "100%", height: 26, width: 300 }}
        >
          <div data-composer-status-bump="" style={{ width: 80, height: 26 }} />
        </div>
        <div data-slot="composer-host" style={{ height: 200 }}>
          <div ref={ref} data-chat-composer-surface="">
            <div
              className="composer-tiptap ProseMirror"
              contentEditable
              suppressContentEditableWarning
            >
              <p>Keep bold and code</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

it("cuts what leaves at the task tab, also when the field closes in two steps", async () => {
  await using screen = await render(<Dock />);
  const surface = screen.container.querySelector<HTMLElement>("[data-chat-composer-surface]")!;
  const host = surface.parentElement!;
  const tabs = screen.container.querySelector<HTMLElement>("[data-composer-status-bumps]")!;
  await vi.waitFor(() => expect(surface.hasAttribute("data-composer-ready")).toBe(true));
  startPromptFlight(surface, "outgoing");
  surface.querySelector("p")!.textContent = "";
  host.style.height = "120px";
  appendBubble(screen.container);
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight-shell")).not.toBeNull());
  await vi.waitFor(() => expect(tabs.getAnimations()[0]?.startTime).not.toBeNull());
  const started = tabs.getAnimations()[0]!;
  host.style.height = "100px";
  await vi.waitFor(() => expect(tabs.getAnimations()[0]).not.toBe(started));
  const [shell, open] = [".prompt-flight", ".prompt-flight-well"].map((name) =>
    document.querySelector<HTMLElement>(`${name} > div`)!,
  );
  const held = [shell!, open!].map((pane) => pane.firstElementChild!);
  const clocks = [tabs, shell!, open!, ...held].flatMap((node) => node.getAnimations());
  expect(clocks).toHaveLength(5);
  for (const clock of clocks) clock.pause();
  for (let time = 0; time < 240; time += 20) {
    for (const clock of clocks) clock.currentTime = time;
    const top = tabs.getBoundingClientRect().top;
    const reach = tabs.firstElementChild!.getBoundingClientRect().right;
    for (const pane of [shell!, open!]) {
      const corners = pane.style.clipPath
        .slice("polygon(".length, -1)
        .split(",")
        .map((corner) => corner.trim().split(" ").map(parseFloat) as [number, number]);
      const from = pane.getBoundingClientRect().top;
      // Over the tab it ends at the top of the tab, and beside it at the glass.
      const [glass, lid] = corners.slice(-3) as [[number, number], [number, number]];
      expect(lid[0]).toBeCloseTo(reach, 0);
      expect(from + lid[1], `${time} ms`).toBeCloseTo(top, 0);
      expect(from + glass[1], `${time} ms`).toBeCloseTo(top + 26, 0);
    }
    // Only the cut moves. What it lets through is on its own way.
    for (const node of held) expect(node.getBoundingClientRect().top).toBeCloseTo(0, 0);
  }
});

it("keeps all four decoded pictures in order through upload ID changes and slow replacement", async () => {
  await using screen = await render(<div data-chat-composer-expanded-image="true" />);
  const source = screen.container.querySelector<HTMLElement>(
    "[data-chat-composer-expanded-image]",
  )!;
  source.style.cssText = "display:flex;gap:8px";
  const destination = document.createElement("div");
  destination.style.cssText = "display:grid;grid-template-columns:120px 120px;gap:1px";
  screen.container.append(destination);
  for (let i = 0; i < 4; i++) {
    const image = new Image(64, 64);
    image.src =
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg width="200" height="100" xmlns="http://www.w3.org/2000/svg"><rect width="200" height="100" fill="red"/></svg>',
      );
    await image.decode();
    source.append(image);
    destination.insertAdjacentHTML(
      "beforeend",
      '<div data-prompt-image="server' +
        i +
        '" style="position:relative;width:120px;height:90px"></div>',
    );
  }
  const photos = capturePromptImages(screen.container, "pictures");
  expect(promptImageAspect("pictures", 0)).toBe(2);
  source.replaceChildren();
  const layer = document.createElement("div");
  screen.container.append(layer);
  const clock = movePromptImages(photos, destination, layer, false);
  expect(clock?.effect?.getTiming().duration).toBe(240);
  expect(layer.querySelectorAll("canvas")).toHaveLength(4);
  const animations = expectApart(photos, layer);
  for (const animation of animations) animation.finish();
  layer.remove();
  handOffImages(photos, destination);
  for (const { bitmap } of photos) {
    expect(bitmap.getBoundingClientRect().width).toBe(120);
    expect(bitmap.getBoundingClientRect().height).toBe(90);
    expect(getComputedStyle(bitmap).clipPath).toBe("none");
  }
  expect([...destination.querySelectorAll("canvas")]).toEqual(photos.map((photo) => photo.bitmap));
  releasePromptImages("pictures", photos);
  expect(promptImageAspect("pictures", 0)).toBeUndefined();

  // Sent on before any upload is there: what stands in the slots travels again.
  const again = capturePromptImages(destination, "again");
  expect(again.map(({ index, bitmap }) => [index, bitmap.width, bitmap.height])).toEqual(
    [0, 1, 2, 3].map((index) => [index, 200, 100]),
  );
  expect(again[0]!.bitmap.getContext("2d")!.getImageData(9, 9, 1, 1).data[0]).toBe(255);
  releasePromptImages("again", again);

  // The draft's own copy is on loan. Only the uploaded picture takes over.
  const [slot, other] = [...destination.children] as [Element, Element];
  const loan = URL.createObjectURL(await (await fetch(PIXEL)).blob());
  const show = async (place: Element, src: string) => {
    const picture = new Image();
    picture.src = src;
    place.prepend(picture);
    await picture.decode();
    picture.dispatchEvent(new Event("load"));
    return picture;
  };
  const image = await show(slot, loan);
  await show(other, PIXEL);
  await vi.waitFor(() => expect(other.querySelector("canvas")).toBeNull());
  expect(slot.querySelector("canvas")).not.toBeNull();
  image.src = PIXEL;
  await vi.waitFor(() => expect(slot.querySelector("canvas")).toBeNull());
  URL.revokeObjectURL(loan);
});

it("lands immediately under reduced motion", async () => {
  await using screen = await render(<Draft />);
  const surface = screen.container.querySelector<HTMLElement>("[data-chat-composer-surface]")!;
  document.documentElement.style.setProperty("--t3-reduced-motion", "always-reduce");
  try {
    startPromptFlight(surface, "outgoing");
    const bubble = appendBubble(screen.container);
    await Promise.resolve();
    expect(document.querySelector(".prompt-flight")).toBeNull();
    expect(bubble.closest("[data-prompt-landing]")).toBeNull();
  } finally {
    document.documentElement.style.removeProperty("--t3-reduced-motion");
    endDelivery("outgoing");
  }
});

it("mutes a sent message until it landed and its agent has it", async () => {
  const row = (item?: object) =>
    ({
      kind: "message",
      id: "sent",
      message: { role: "user", id: "sent" },
      projectedItem: {
        item: { type: "user_message", messageId: "sent", status: "completed", ...item },
      },
    }) as unknown as Extract<MessagesTimelineRow, { kind: "message" }>;
  function Sent({ item }: { item?: object }) {
    return <div>{useSentWait(row(item), true) ?? "color"}</div>;
  }
  const has = { agentAcceptedAt: 1 };
  beginDelivery("sent", false);
  const land = holdPromptResponse("sent");
  await using screen = await render(<Sent />);
  expect(screen.container.textContent).toBe("waiting");
  await screen.rerender(<Sent item={has} />);
  expect(screen.container.textContent).toBe("waiting");
  land();
  await vi.waitFor(() => expect(screen.container.textContent).toBe("clear"));
  await vi.waitFor(() => expect(screen.container.textContent).toBe("color"), { timeout: 3000 });
  await screen.rerender(<Sent key="back" item={has} />);
  expect(screen.container.textContent).toBe("color");
  endDelivery("sent");
  await screen.rerender(<Sent key="steer" item={{ status: "pending" }} />);
  expect(screen.container.textContent).toBe("waiting");
  await screen.rerender(<Sent key="steer" item={{ status: "failed" }} />);
  await vi.waitFor(() => expect(screen.container.textContent).toBe("color"), { timeout: 3000 });
});
