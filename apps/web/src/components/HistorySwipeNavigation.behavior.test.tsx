// @vitest-environment jsdom

import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  persistClientSettingsPatch,
} from "~/hooks/useSettings";

const navigationHistoryMocks = vi.hoisted(() => ({
  canNavigateHistory: vi.fn(() => true),
  navigateHistory: vi.fn(),
}));

vi.mock("../navigationHistory", () => ({
  canNavigateHistory: navigationHistoryMocks.canNavigateHistory,
  navigateHistory: navigationHistoryMocks.navigateHistory,
}));

import { HistorySwipeNavigation } from "./HistorySwipeNavigation";

let root: Root;
let container: HTMLDivElement;
let scrollEndListener: (() => void) | null = null;

function dispatchHorizontalSwipeBack() {
  window.dispatchEvent(
    new WheelEvent("wheel", {
      deltaX: -20,
      deltaY: 0,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      clientY: 200,
    }),
  );
  window.dispatchEvent(
    new WheelEvent("wheel", {
      deltaX: -140,
      deltaY: 0,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      clientY: 200,
    }),
  );
  scrollEndListener?.();
}

function dispatchWheelSequence(events: ReadonlyArray<readonly [number, number]>) {
  for (const [deltaX, deltaY] of events) {
    window.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX,
        deltaY,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        clientY: 200,
      }),
    );
  }
  scrollEndListener?.();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  navigationHistoryMocks.canNavigateHistory.mockReturnValue(true);
  navigationHistoryMocks.navigateHistory.mockClear();
  scrollEndListener = null;
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      onTrackpadScrollBegin: () => () => {},
      onTrackpadScrollEnd: (listener: () => void) => {
        scrollEndListener = listener;
        return () => {
          if (scrollEndListener === listener) scrollEndListener = null;
        };
      },
    },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => {
    root.unmount();
  });
  container.remove();
  Reflect.deleteProperty(window, "desktopBridge");
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  __resetClientSettingsPersistenceForTests();
});

describe("HistorySwipeNavigation", () => {
  it("stays disabled by default and ignores horizontal trackpad swipes", async () => {
    await act(() => {
      root.render(<HistorySwipeNavigation />);
    });

    await act(() => {
      dispatchHorizontalSwipeBack();
    });

    expect(scrollEndListener).toBeNull();
    expect(navigationHistoryMocks.navigateHistory).not.toHaveBeenCalled();
    expect(container.innerHTML).toBe("");
  });

  it("navigates on horizontal trackpad swipes when enabled in settings and stops when disabled again", async () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      trackpadSwipeNavigationEnabled: true,
    });

    await act(() => {
      root.render(<HistorySwipeNavigation />);
    });

    expect(scrollEndListener).not.toBeNull();

    await act(() => {
      dispatchHorizontalSwipeBack();
    });

    expect(navigationHistoryMocks.navigateHistory).toHaveBeenCalledTimes(1);
    expect(navigationHistoryMocks.navigateHistory).toHaveBeenCalledWith("back");

    await act(async () => {
      await persistClientSettingsPatch({ trackpadSwipeNavigationEnabled: false }, async () => {});
    });

    expect(scrollEndListener).toBeNull();

    await act(() => {
      dispatchHorizontalSwipeBack();
    });

    expect(navigationHistoryMocks.navigateHistory).toHaveBeenCalledTimes(1);
  });
});

describe("HistorySwipeNavigation with vertical drift", () => {
  // A vertical scroll 15° off vertical, like reading down a thread's agent trace.
  const drift = Array.from({ length: 30 }, () => [-4, 15] as const);
  it.each([
    ["a vertical scroll that starts slightly diagonally keeps the thread", [[-5, 3], ...drift], 0],
    [
      "a swipe that leans diagonally for two events navigates",
      [
        [-5, 3],
        [-2, 2],
        [-150, 0],
      ],
      1,
    ],
    ["a single diagonal event past the trigger keeps the thread", [[-130, 100]], 0],
  ] as const)("%s", async (_name, events, navigations) => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      trackpadSwipeNavigationEnabled: true,
    });
    await act(() => {
      root.render(<HistorySwipeNavigation />);
    });

    await act(() => {
      dispatchWheelSequence(events);
    });

    expect(navigationHistoryMocks.navigateHistory).toHaveBeenCalledTimes(navigations);
  });
});
