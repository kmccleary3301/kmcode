import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { TypographySection } from "./TypographySettings";

const state = vi.hoisted(() => ({
  searchTargetId: null as string | null,
  settings: null as UnifiedSettings | null,
  listeners: new Set<() => void>(),
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() =>
    useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () => state.settings ?? DEFAULT_UNIFIED_SETTINGS,
    )) as never,
  useUpdateScopedSettings: (() => (patch: Partial<UnifiedSettings>) => {
    state.settings = { ...(state.settings ?? DEFAULT_UNIFIED_SETTINGS), ...patch };
    for (const listener of state.listeners) listener();
  }) as never,
}));
// The previews mount Ghostty and Shiki, which this test does not exercise.
vi.mock(import("./SettingsFontPreviews"), () => ({
  CodeFontPreview: () => <div />,
  PromptFontPreview: () => <div />,
  TerminalFontPreview: () => <div />,
  TextFontPreview: () => <div />,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
}));

function setup(searchTargetId: string | null) {
  state.searchTargetId = searchTargetId;
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.listeners.clear();
  removeLocalStorageItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY);
  return {
    [Symbol.dispose]: () => {
      state.settings = DEFAULT_UNIFIED_SETTINGS;
      state.listeners.clear();
      removeLocalStorageItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY);
    },
  };
}

async function dispatchEscape(input: { element(): Element }) {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  let propagated = false;
  const onDocumentKeyDown = (received: KeyboardEvent) => {
    if (received === event) propagated = true;
  };
  document.addEventListener("keydown", onDocumentKeyDown);
  try {
    await act(() => input.element().dispatchEvent(event));
  } finally {
    document.removeEventListener("keydown", onDocumentKeyDown);
  }
  return { defaultPrevented: event.defaultPrevented, propagated };
}

describe("TypographySection", () => {
  it("reveals separate prompt, code and terminal controls and restores the shared font", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    const advanced = screen.getByRole("switch", { name: "Show advanced typography settings" });
    const shared = screen.getByRole("textbox", { name: "Monospace font family" });
    await expect.element(shared).toBeVisible();
    await advanced.click();
    await expect.element(shared).not.toBeInTheDocument();
    for (const name of ["Prompt", "Code", "Terminal"]) {
      await expect
        .element(screen.getByRole("textbox", { name: `${name} font family` }))
        .toBeVisible();
    }
    await advanced.click();
    await expect.element(shared).toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Terminal font family" }))
      .not.toBeInTheDocument();
  });

  it.each([760, 560, 340])("keeps its controls inside a card %ipx wide", async (width) => {
    using _storage = setup("terminal-font");
    await using screen = await render(
      <div data-testid="column" style={{ width }}>
        <TypographySection />
      </div>,
    );
    const edge = screen.getByTestId("column").element().getBoundingClientRect().right;
    const controls = [
      ...screen.getByRole("combobox").elements(),
      ...screen.getByRole("textbox").elements(),
    ];
    expect(controls.length).toBeGreaterThan(4);
    for (const control of controls)
      expect(control.getBoundingClientRect().right).toBeLessThan(edge);
  });

  it("keeps the separate terminal font active after a search jump", async () => {
    using _storage = setup("terminal-font");
    await using screen = await render(<TypographySection />);
    state.searchTargetId = null;
    await screen.rerender(<TypographySection />);
    await expect
      .element(screen.getByRole("textbox", { name: "Terminal font family" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("switch", { name: "Show advanced typography settings" }))
      .toBeChecked();
  });

  it("trims whitespace from font family input before saving", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    using _timers = fakeTimers();
    const input = screen.getByRole("textbox", { name: "Interface font family" });
    const resetButton = screen.getByRole("button", { name: "Reset interface font to default" });

    const initialSettings = state.settings;
    await input.fill("   ");
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue("");
    await expect.element(resetButton).not.toBeInTheDocument();
    expect(state.settings).toBe(initialSettings);

    await input.fill("  monospace  ");
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue("monospace");
    expect(state.settings?.fontFamilySans).toBe("monospace");

    // A debounced save of the trimmed value must not strip the space the user is typing.
    const savedSettings = state.settings;
    await userEvent.keyboard(" ");
    await act(() => vi.advanceTimersByTime(400));
    expect(state.settings).toBe(savedSettings);
    await expect.element(input).toHaveValue("monospace ");
    expect(await dispatchEscape(input)).toEqual({ defaultPrevented: false, propagated: true });
    await userEvent.tab();
    await expect.element(input).toHaveValue("monospace");

    await input.fill("  NoSuchFont  ");
    await userEvent.tab();
    await expect.element(input).toHaveValue("  NoSuchFont  ");
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
    expect(state.settings).toBe(savedSettings);
  });

  it("saves a separate Markdown text family", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    const input = screen.getByRole("textbox", { name: "Text font family" });

    await input.fill("monospace");
    await userEvent.keyboard("{Enter}");

    expect(state.settings?.fontFamilyText).toBe("monospace");
  });
  it("adjusts Markdown text font size with its slider", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    const slider = screen.getByRole("slider", { name: "Text font size slider" });

    await userEvent.click(slider);
    const valueAfterClick = state.settings?.fontSizeText ?? DEFAULT_UNIFIED_SETTINGS.fontSizeText;
    await userEvent.keyboard("{ArrowRight}");

    expect(state.settings?.fontSizeText).toBe(valueAfterClick + 1);
  });
});
