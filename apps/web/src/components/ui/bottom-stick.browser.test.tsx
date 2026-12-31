import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { useBottomStick } from "./bottom-stick";

function BottomStickHarness({
  initialHeight = 200,
  nested = false,
}: {
  initialHeight?: number;
  nested?: boolean;
}) {
  const [height, setHeight] = useState(initialHeight);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const { mode, jumpToBottom } = useBottomStick(viewport, content, "sticky");

  return (
    <>
      <div ref={setViewport} data-bottom-stick-viewport style={{ height: 100, overflowY: "auto" }}>
        <div ref={setContent} style={{ height }}>
          {nested && (
            <div data-testid="nested-scroller" style={{ height: 30, overflowY: "auto" }}>
              <div style={{ height: 200 }} />
            </div>
          )}
        </div>
      </div>
      <output data-bottom-stick-mode={mode}>{mode}</output>
      <button type="button" onClick={() => setHeight(700)}>
        Grow
      </button>
      <button type="button" onClick={jumpToBottom}>
        Jump to latest
      </button>
    </>
  );
}

function sendWheel(viewport: HTMLElement, init: WheelEventInit) {
  viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init }));
}

function sendSmallUpwardScroll(viewport: HTMLElement, input: () => void) {
  input();
  viewport.scrollTop -= 1;
  viewport.dispatchEvent(new Event("scroll"));
}

function mode(container: HTMLElement) {
  return container
    .querySelector("[data-bottom-stick-mode]")
    ?.getAttribute("data-bottom-stick-mode");
}

it("interrupts stream-following and return motion on a one-pixel upward gesture", async () => {
  using _timers = fakeTimers();
  await using screen = await render(<BottomStickHarness />);
  const viewport = screen.container.querySelector<HTMLElement>("[data-bottom-stick-viewport]")!;
  const initialTop = viewport.scrollTop;
  expect(initialTop).toBeGreaterThan(0);
  await act(() => {
    sendSmallUpwardScroll(viewport, () => sendWheel(viewport, { deltaY: -1 }));
  });
  expect(mode(screen.container)).toBe("detached");
  await screen.getByRole("button", { name: "Grow" }).click();
  await act(() => vi.advanceTimersByTime(600));
  expect(viewport.scrollTop).toBe(initialTop - 1);

  await screen.getByRole("button", { name: "Jump to latest" }).click();
  await act(() => vi.advanceTimersByTime(48));
  expect(mode(screen.container)).toBe("returning");
  expect(viewport.scrollTop).toBeGreaterThan(initialTop);
  await act(() => {
    sendSmallUpwardScroll(viewport, () =>
      viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })),
    );
  });
  expect(mode(screen.container)).toBe("detached");
  const keyTop = viewport.scrollTop;
  await act(() => vi.advanceTimersByTime(600));
  expect(viewport.scrollTop).toBe(keyTop);

  await act(() => {
    viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight;
    viewport.dispatchEvent(new Event("scroll"));
  });
  expect(mode(screen.container)).toBe("sticky");
});

it("leaves zoom and horizontal gestures alone and respects nested scroll chaining", async () => {
  await using screen = await render(<BottomStickHarness nested />);
  const viewport = screen.container.querySelector<HTMLElement>("[data-bottom-stick-viewport]")!;
  const nested = screen.container.querySelector<HTMLElement>("[data-testid='nested-scroller']")!;
  await expect.poll(() => viewport.scrollTop).toBe(viewport.scrollHeight - viewport.clientHeight);

  await act(() => {
    sendWheel(viewport, { deltaX: 10 });
    sendWheel(viewport, { deltaY: -1, ctrlKey: true });
    sendWheel(viewport, { deltaY: -1, shiftKey: true });
  });
  expect(mode(screen.container)).toBe("sticky");

  nested.scrollTop = 10;
  await act(() => sendWheel(nested, { deltaY: -1 }));
  expect(mode(screen.container)).toBe("sticky");

  nested.scrollTop = 0;
  await act(() => sendWheel(nested, { deltaY: -1 }));
  expect(mode(screen.container)).toBe("detached");
});

it("does not detach when upward input chains past a viewport without overflow", async () => {
  await using screen = await render(<BottomStickHarness initialHeight={80} />);
  const viewport = screen.container.querySelector<HTMLElement>("[data-bottom-stick-viewport]")!;
  await expect.poll(() => viewport.scrollHeight).toBeLessThanOrEqual(viewport.clientHeight);

  await act(() => sendWheel(viewport, { deltaY: -1 }));
  expect(mode(screen.container)).toBe("sticky");
});
