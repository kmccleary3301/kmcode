import { describe, expect, it } from "vite-plus/test";

import { observeVisibleAnimation } from "./visibleAnimation";

class TestIntersectionObserver implements IntersectionObserver {
  static readonly instances: TestIntersectionObserver[] = [];
  readonly root = null;
  readonly rootMargin = "0px";
  readonly scrollMargin = "0px";
  readonly thresholds = [0];

  constructor(
    private readonly callback: IntersectionObserverCallback,
    _options?: IntersectionObserverInit,
  ) {
    TestIntersectionObserver.instances.push(this);
  }

  observe(_target: Element) {}

  unobserve(_target: Element) {}

  disconnect() {}

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  report(target: Element, isIntersecting: boolean) {
    const rect = target.getBoundingClientRect();
    const entry: IntersectionObserverEntry = {
      boundingClientRect: rect,
      intersectionRatio: isIntersecting ? 1 : 0,
      intersectionRect: rect,
      isIntersecting,
      rootBounds: null,
      target,
      time: 0,
    };
    this.callback([entry], this);
  }
}

class RestoreIntersectionObserver implements Disposable {
  constructor(private readonly previous: typeof IntersectionObserver) {}

  [Symbol.dispose]() {
    globalThis.IntersectionObserver = this.previous;
  }
}

describe("observeVisibleAnimation", () => {
  it("runs at once and stops while the element is out of view", () => {
    using _restore = new RestoreIntersectionObserver(globalThis.IntersectionObserver);
    globalThis.IntersectionObserver = TestIntersectionObserver;
    TestIntersectionObserver.instances.length = 0;

    const element = document.createElement("div");
    const changes: boolean[] = [];

    const cleanup = observeVisibleAnimation(element, (running) => changes.push(running));
    expect(changes).toEqual([true]);
    const observer = TestIntersectionObserver.instances[0];
    if (!observer) throw new Error("Expected a shared intersection observer");

    observer.report(element, false);
    observer.report(element, true);

    expect(changes).toEqual([true, false, true]);
    cleanup?.();
  });
});
