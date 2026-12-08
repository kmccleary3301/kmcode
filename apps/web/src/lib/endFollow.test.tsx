// @vitest-environment jsdom

import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useEndFollow } from "./endFollow";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe("useEndFollow", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    Object.defineProperty(document, "elementFromPoint", { value: () => null, configurable: true });
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
    vi.unstubAllGlobals();
  });

  it("detaches live follow when dragging upward scrolls away from end, and releases pointer hold via window capture", () => {
    let attachedRefHandle: { current: boolean } | null = null;
    let scrollerEl: HTMLDivElement | null = null;

    function Harness() {
      const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
      const [footer, setFooter] = useState<HTMLDivElement | null>(null);
      const { attachedRef } = useEndFollow({
        scroller,
        footer,
        follows: true,
        live: true,
      });
      attachedRefHandle = attachedRef;
      useEffect(() => {
        scrollerEl = scroller;
      }, [scroller]);
      return (
        <div ref={setScroller}>
          <div>
            <div ref={setFooter} />
          </div>
        </div>
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    if (scrollerEl === null) throw new Error("Expected scroller element to mount");
    const scroller: HTMLDivElement = scrollerEl;
    let scrollTopValue = 800;
    Object.defineProperty(scroller, "scrollHeight", { value: 1200, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(scroller, "scrollTop", {
      get: () => scrollTopValue,
      set: (value: number) => {
        scrollTopValue = value;
      },
      configurable: true,
    });

    // Establish baseline at end.
    act(() => {
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(attachedRefHandle?.current).toBe(true);

    // Start dragging upward to select text past the top edge.
    act(() => {
      scroller.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      scrollTopValue = 650;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(attachedRefHandle?.current).toBe(false);

    // Re-attach by returning to end; a child stopping propagation on pointerup must still release pointerHeld.
    const child = document.createElement("div");
    scroller.appendChild(child);
    child.addEventListener("pointerup", (event) => event.stopPropagation());

    act(() => {
      scrollTopValue = 800;
      scroller.dispatchEvent(new Event("scroll"));
    });
    expect(attachedRefHandle?.current).toBe(true);

    act(() => {
      scroller.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      child.dispatchEvent(new Event("pointerup", { bubbles: true }));
    });
    // Advance past READER_INTENT_MS so only a leaked pointerHeld could detach.
    const nowSpy = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 5_000);
    try {
      act(() => {
        scrollTopValue = 700;
        scroller.dispatchEvent(new Event("scroll"));
      });
      // Since pointerHeld was properly cleared on capture pointerup, endFollow pins back to end.
      expect(attachedRefHandle?.current).toBe(true);
      expect(scrollTopValue).toBe(800);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
