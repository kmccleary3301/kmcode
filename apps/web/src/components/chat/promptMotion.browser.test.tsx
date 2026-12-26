import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";
import { promotePrompt, startPromptFlight } from "./promptMotion";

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
  useReceipt,
} from "./timelineArrival";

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
  const ink = document.querySelector<HTMLElement>(".prompt-flight-ink")!;
  const shell = document.querySelector<HTMLElement>(".prompt-flight-shell")!;
  expect(shell.parentElement!.style.clipPath).toContain("inset");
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

it.each([true, false])(
  "promotes the card itself on one straight clock, keyboard %s",
  async (keyboard) => {
    await using screen = await render(<Draft />);
    const card = document.createElement("li");
    card.innerHTML =
      '<div data-queued-message-bubble style="border:1px dashed;margin-left:48px"><p data-queued-message-text>Keep bold and code</p></div><div data-queue-actions>Send now</div>';
    screen.container.firstElementChild!.prepend(card);
    promotePrompt(card, "outgoing", keyboard);
    card.remove();
    appendBubble(screen.container);
    await Promise.resolve();
    if (keyboard) {
      expect(document.querySelector(".prompt-flight")).toBeNull();
      return;
    }
    await vi.waitFor(() => expect(document.querySelector(".prompt-flight-shell")).not.toBeNull());
    const shell = document.querySelector<HTMLElement>(".prompt-flight-shell")!;
    expect(shell.getAnimations().map((a) => a.effect!.getTiming().duration)).toEqual([240, 240]);
    expect(
      shell.getAnimations({ subtree: true }).map((a) => a.effect!.getTiming().duration),
    ).toContain(90);
    expect(document.querySelector(".prompt-flight-ink")?.textContent).toContain(
      "Keep bold and code",
    );
    await vi.waitFor(() => expect(shell.isConnected).toBe(false));
  },
);

it("keeps all four decoded pictures in order through upload ID changes and slow replacement", async () => {
  await using screen = await render(<div data-chat-composer-expanded-image="true" />);
  const source = screen.container.firstElementChild!;
  const destination = document.createElement("div");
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
  for (const photo of photos)
    for (const animation of photo.bitmap.getAnimations()) animation.finish();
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

it("latches an early receipt and never repeats it on remount", async () => {
  const row = {
    kind: "message",
    id: "received",
    message: { role: "user", id: "received" },
    projectedItem: {
      item: {
        type: "user_message",
        messageId: "received",
        status: "completed",
        agentAcceptedAt: 1,
      },
    },
  } as unknown as Extract<MessagesTimelineRow, { kind: "message" }>;
  function Receipt() {
    const { bubble, shown } = useReceipt(row);
    return <div ref={bubble}>{shown ? "received" : "pending"}</div>;
  }
  beginDelivery(row.id, false);
  const land = holdPromptResponse(row.id);
  await using screen = await render(<Receipt />);
  expect(screen.container.textContent).toBe("pending");
  land();
  await vi.waitFor(() => expect(screen.container.textContent).toBe("received"));
  await vi.waitFor(() => expect(screen.container.textContent).toBe("pending"), { timeout: 3000 });
  await screen.rerender(<Receipt key="back" />);
  expect(screen.container.textContent).toBe("pending");
  endDelivery(row.id);
});
