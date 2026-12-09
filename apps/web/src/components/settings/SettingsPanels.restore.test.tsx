import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts";
import type { OptionalNavigationEntry } from "@t3tools/client-runtime/navigation-entries";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { reactHookHarness as hooks } from "../../test/reactHookHarness";

const state = vi.hoisted(() => ({
  settings: null as UnifiedSettings | null,
  hiddenNavigationEntries: [] as OptionalNavigationEntry[],
  setHiddenNavigationEntries: vi.fn(),
  update: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const { reactHookHarness } = await import("../../test/reactHookHarness");
  return {
    ...actual,
    useCallback: reactHookHarness.useCallback,
    useMemo: reactHookHarness.useMemo,
  };
});

vi.mock("react/compiler-runtime", async () => {
  const { reactHookHarness } = await import("../../test/reactHookHarness");
  return { c: reactHookHarness.useMemoCache };
});

vi.mock("../../hooks/useHiddenNavigationEntries", () => ({
  useHiddenNavigationEntries: () =>
    [state.hiddenNavigationEntries, state.setHiddenNavigationEntries] as const,
}));

vi.mock("../../hooks/useTheme", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useTheme")>()),
  useTheme: () => ({
    theme: "system",
    followSystem: true,
    themeHalves: null,
    setTheme: vi.fn(),
    setFollowSystem: vi.fn(),
    setThemeHalf: vi.fn(),
    clearThemeHalves: vi.fn(),
  }),
  readThemePreference: () => "system",
  readThemeHalves: () => null,
  readAppearanceModePreference: () => "system",
}));

vi.mock("./useScopedSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./useScopedSettings")>()),
  useScopedSettings: () => state.settings,
  useUpdateScopedSettings: () => state.update,
}));

vi.mock("../../localApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../localApi")>()),
  readLocalApi: () => ({ dialogs: { confirm: state.confirm } }),
}));

import { useSettingsRestore } from "./SettingsPanels";

beforeEach(() => {
  hooks.reset();
  vi.clearAllMocks();
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS };
  state.hiddenNavigationEntries = [];
  state.confirm.mockResolvedValue(true);
});

describe("restoring V2 settings", () => {
  it.each([
    ["persistComposerContextStrip", "Composer context"],
    ["autoResumeLimitedThreads", "Auto-resume limited threads"],
    ["snoozeLimitedThreads", "Snooze limited threads"],
  ] as const)("restores %s when it is the only changed setting", async (key, label) => {
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, [key]: true };
    hooks.beginRender();
    const restore = useSettingsRestore();

    expect(restore.changedSettingLabels).toEqual([label]);
    await restore.restoreDefaults();

    expect(state.confirm.mock.calls[0]?.[0]).toContain(label);
    expect(state.update).toHaveBeenCalledOnce();
    expect(state.update.mock.calls[0]?.[0][key]).toBe(DEFAULT_UNIFIED_SETTINGS[key]);
  });

  it("restores thread title instructions", async () => {
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      threadTitleInstructions: "Use fewer words.",
    };
    hooks.beginRender();
    const restore = useSettingsRestore();

    expect(restore.changedSettingLabels).toEqual(["Thread title instructions"]);
    await restore.restoreDefaults();

    expect(state.confirm.mock.calls[0]?.[0]).toContain("Thread title instructions");
    expect(state.update.mock.calls[0]?.[0].threadTitleInstructions).toBe(
      DEFAULT_UNIFIED_SETTINGS.threadTitleInstructions,
    );
  });

  it("restores sidebar thread rows and font smoothing", async () => {
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      sidebarRowLayout: {
        top: ["title"],
        middle: [],
        bottom: [],
        hidden: ["branch", "diffStat", "time"],
      },
      fontSmoothing: false,
    };
    hooks.beginRender();
    const restore = useSettingsRestore();

    expect(restore.changedSettingLabels).toEqual(["Font smoothing", "Sidebar thread rows"]);
    await restore.restoreDefaults();

    expect(state.update).toHaveBeenCalledOnce();
    expect(state.update.mock.calls[0]?.[0].sidebarRowLayout).toEqual(
      DEFAULT_UNIFIED_SETTINGS.sidebarRowLayout,
    );
    expect(state.update.mock.calls[0]?.[0].fontSmoothing).toBe(
      DEFAULT_UNIFIED_SETTINGS.fontSmoothing,
    );
  });

  it("restores hidden navigation entries", async () => {
    state.hiddenNavigationEntries = ["usage"];
    hooks.beginRender();
    const restore = useSettingsRestore();

    expect(restore.changedSettingLabels).toEqual(["Navigation entries"]);
    await restore.restoreDefaults();

    expect(state.confirm.mock.calls[0]?.[0]).toContain("Navigation entries");
    expect(state.setHiddenNavigationEntries).toHaveBeenCalledWith([]);
  });

  it("does not reset settings after cancellation", async () => {
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, autoResumeLimitedThreads: true };
    state.confirm.mockResolvedValue(false);
    hooks.beginRender();

    await useSettingsRestore().restoreDefaults();

    expect(state.confirm).toHaveBeenCalledOnce();
    expect(state.update).not.toHaveBeenCalled();
  });
});
