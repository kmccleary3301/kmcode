import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { isRightPanelOpen, useRightPanelStore } from "../rightPanelStore";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "./guards";

class FakeElement extends EventTarget {
  constructor(private readonly selectors: ReadonlySet<string>) {
    super();
  }
  closest(selector: string) {
    return this.selectors.has(selector) ? this : null;
  }
}

class FakeButtonElement extends FakeElement {}

function makeKeyEvent(
  target: EventTarget | null,
  overrides: Partial<KeyboardEvent> = {},
): KeyboardEvent {
  const event = Object.assign(new Event("keydown", { cancelable: true }), {
    key: "k",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  });
  Object.defineProperty(event, "target", { value: target });
  return event as unknown as KeyboardEvent;
}

describe("shortcut guards", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lets unmodified Enter and Space activate confirmation dialog buttons without preventDefault", () => {
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLButtonElement", FakeButtonElement);
    const button = new FakeButtonElement(new Set(['[role="alertdialog"]']));

    for (const key of ["Enter", " "]) {
      const event = makeKeyEvent(button, { key });
      expect(blockConfirmationShortcut(event)).toBe(true);
      expect(event.defaultPrevented).toBe(false);
    }

    const modifiedEnter = makeKeyEvent(button, { key: "Enter", metaKey: true });
    expect(blockConfirmationShortcut(modifiedEnter)).toBe(true);
    expect(modifiedEnter.defaultPrevented).toBe(true);

    const otherKey = makeKeyEvent(button, { key: "k", metaKey: true });
    expect(blockConfirmationShortcut(otherKey)).toBe(true);
    expect(otherKey.defaultPrevented).toBe(true);

    const nonButton = new FakeElement(new Set(['[role="alertdialog"]']));
    const nonButtonEnter = makeKeyEvent(nonButton, { key: "Enter" });
    expect(blockConfirmationShortcut(nonButtonEnter)).toBe(true);
    expect(nonButtonEnter.defaultPrevented).toBe(true);

    const outside = new FakeButtonElement(new Set());
    const outsideEvent = makeKeyEvent(outside, { key: "k", metaKey: true });
    expect(blockConfirmationShortcut(outsideEvent)).toBe(false);
    expect(outsideEvent.defaultPrevented).toBe(false);
  });

  it("detects targets inside keybinding capture controls", () => {
    vi.stubGlobal("Element", FakeElement);
    expect(isInsideKeybindingCapture(new FakeElement(new Set(["[data-keybinding-capture]"])))).toBe(
      true,
    );
    expect(isInsideKeybindingCapture(new FakeElement(new Set()))).toBe(false);
    expect(isInsideKeybindingCapture(null)).toBe(false);
  });

  it("reads the active thread right panel visibility via isRightPanelOpen", () => {
    const ref = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("panel-thread"));
    useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
    expect(isRightPanelOpen(ref)).toBe(false);
    expect(isRightPanelOpen(null)).toBe(false);

    useRightPanelStore.getState().toggle(ref, "diff");
    expect(isRightPanelOpen(ref)).toBe(true);

    useRightPanelStore.getState().close(ref);
    expect(isRightPanelOpen(ref)).toBe(false);
  });
});
