import type { ReactElement } from "react";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettingsPatch } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { reactHookHarness as hooks } from "../../test/reactHookHarness";
import { visitElements } from "../../test/reactElementTree";

const store = vi.hoisted(() => ({
  settings: null as typeof DEFAULT_CLIENT_SETTINGS | null,
  update: vi.fn<(patch: ClientSettingsPatch) => void>(),
}));

// Vitest hoists mocks before imports, so the real React module must be loaded inside the factory.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const { reactHookHarness } = await import("../../test/reactHookHarness");
  return {
    ...actual,
    useCallback: reactHookHarness.useCallback,
    useMemo: reactHookHarness.useMemo,
  };
});

// The compiler runtime mock also needs the harness after Vitest hoists mock factories.
vi.mock("react/compiler-runtime", async () => {
  const { reactHookHarness } = await import("../../test/reactHookHarness");
  return { c: reactHookHarness.useMemoCache };
});

vi.mock("../../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    select(store.settings ?? DEFAULT_CLIENT_SETTINGS),
  useUpdateClientSettings: () => store.update,
}));

import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";

function render() {
  hooks.beginRender();
  return SidebarRowLayoutRow();
}

function lineSelect(tree: ReactElement, id: string) {
  const select = visitElements(
    tree,
    (element) => (element.props as Record<string, unknown>)["data-layout-item"] === id,
  );
  if (!select) throw new Error(`Missing layout control for ${id}`);
  return select.props as { onValueChange: (line: string) => void };
}

beforeEach(() => {
  hooks.reset();
  store.settings = { ...DEFAULT_CLIENT_SETTINGS };
  store.update.mockReset();
  store.update.mockImplementation((patch) => {
    store.settings = { ...store.settings!, ...patch };
  });
});

describe("SidebarRowLayoutRow", () => {
  it("saves a card item when its line changes in the editor", () => {
    lineSelect(render(), "branch").onValueChange("top");

    expect(store.update).toHaveBeenCalledOnce();
    expect(store.settings?.sidebarRowLayout).toMatchObject({
      top: ["projectIcon", "projectName", "time", "branch"],
      middle: ["title"],
      bottom: ["terminals", "pullRequest", "diff", "environment", "agents"],
      hidden: [],
    });
  });
});
