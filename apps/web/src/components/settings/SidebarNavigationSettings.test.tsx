import type { ReactElement } from "react";
import type { OptionalNavigationEntry } from "@t3tools/client-runtime/navigation-entries";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { visitElements } from "../../test/reactElementTree";
import { MenuCheckboxItem } from "../ui/menu";
import { SettingResetButton } from "./settingsLayout";

const store = vi.hoisted(() => ({
  hidden: [] as OptionalNavigationEntry[],
  setHidden:
    vi.fn<
      (
        next:
          | OptionalNavigationEntry[]
          | ((current: OptionalNavigationEntry[]) => OptionalNavigationEntry[]),
      ) => void
    >(),
}));

vi.mock("../../hooks/useHiddenNavigationEntries", () => ({
  useHiddenNavigationEntries: () => [store.hidden, store.setHidden] as const,
}));

import { SidebarNavigationSettings } from "./SidebarNavigationSettings";

function render() {
  return SidebarNavigationSettings();
}

function collectCheckboxItems(tree: ReactElement) {
  const items: ReactElement[] = [];
  visitElements(tree, (element) => {
    if (element.type === MenuCheckboxItem) {
      items.push(element);
    }
    return false;
  });
  return items;
}

beforeEach(() => {
  store.hidden = [];
  store.setHidden.mockReset();
  store.setHidden.mockImplementation((next) => {
    store.hidden = typeof next === "function" ? next(store.hidden) : next;
  });
});

describe("SidebarNavigationSettings", () => {
  it("toggles entries from the menu and resets hidden entries", () => {
    const initial = render();
    const initialItems = collectCheckboxItems(initial);
    expect(initialItems).toHaveLength(2);
    expect(
      initialItems.every(
        (item) =>
          (item.props as { indicatorPlacement?: string; checked?: boolean }).indicatorPlacement ===
            "end" && (item.props as { checked?: boolean }).checked === true,
      ),
    ).toBe(true);
    expect(visitElements(initial, (el) => el.type === SettingResetButton)).toBeNull();

    const usageItem = initialItems.find((item) => item.key === "usage");
    if (!usageItem) throw new Error("Expected usage menu checkbox item");
    (usageItem.props as { onCheckedChange: (checked: boolean) => void }).onCheckedChange(false);
    expect(store.hidden).toEqual(["usage"]);

    const afterHide = render();
    const resetButton = visitElements(afterHide, (el) => el.type === SettingResetButton);
    if (!resetButton) throw new Error("Expected reset button after hiding an entry");
    (resetButton.props as { onClick: () => void }).onClick();
    expect(store.hidden).toEqual([]);
  });
});
