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

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
