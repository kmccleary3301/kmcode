import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import "~/index.css";
import { startPromptFlight } from "./promptMotion";

function Draft() {
  return (
    <div data-t3-surface="canvas">
      <div data-testid="surface">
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
  expect(layer.querySelector("strong")?.textContent).toBe("bold");
  expect(layer.querySelector("code")?.textContent).toBe("code");
  expect(layer.querySelector("[contenteditable], [data-testid]")).toBeNull();
  expect(bubble.hasAttribute("data-prompt-landing")).toBe(true);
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
  for (const bubble of [first, second]) expect(getComputedStyle(bubble).opacity).toBe("1");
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
