// oxlint-disable effecttsgo/node-builtin-import -- inspect authored boot scripts and verify parity with APP_THEME_CATALOG.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";

import { APP_THEME_CATALOG } from "@t3tools/shared/themeCatalog";
import { RESERVED_THEME_IDS, T3_CODE_DARK_THEME_COLORS } from "@t3tools/shared/themePalettes";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { getThemeDefinition, toCanonicalThemeColor } from "./themePalette";

const srcDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const webDir = NodePath.resolve(srcDir, "..");
const repoRoot = NodePath.resolve(webDir, "..", "..");
const indexHtml = NodeFS.readFileSync(NodePath.join(webDir, "index.html"), "utf8");

function extractBootScript(): string {
  const match = indexHtml.match(/<script>\s*\(\(\) => \{[\s\S]*?\}\)\(\);\s*<\/script>/u);
  if (!match) throw new Error("Could not locate inline theme boot script in index.html");
  return match[0].replace(/^<script>/u, "").replace(/<\/script>$/u, "");
}

function runBootScript(options: {
  readonly storage?: Readonly<Record<string, string>>;
  readonly prefersDark?: boolean;
}) {
  const store = new Map<string, string>(Object.entries(options.storage ?? {}));
  const classes = new Set<string>();
  const dataset: Record<string, string | undefined> = {};
  const styleProperties = new Map<string, string>();
  const style = {
    backgroundColor: "",
    colorScheme: "",
    setProperty(name: string, value: string) {
      styleProperties.set(name, value);
    },
    removeProperty(name: string) {
      styleProperties.delete(name);
    },
    getPropertyValue(name: string) {
      return styleProperties.get(name) ?? "";
    },
  };
  const metaThemeColors: Array<{ content: string; setAttribute: (k: string, v: string) => void }> =
    [
      {
        content: "",
        setAttribute(key, value) {
          if (key === "content") this.content = value;
        },
      },
    ];
  const documentElement = {
    dataset,
    style,
    classList: {
      toggle(name: string, force?: boolean) {
        if (force === true) classes.add(name);
        else if (force === false) classes.delete(name);
        else if (classes.has(name)) classes.delete(name);
        else classes.add(name);
        return classes.has(name);
      },
      contains(name: string) {
        return classes.has(name);
      },
    },
  };
  const localStorage = {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
  const windowObj = {
    localStorage,
    matchMedia(query: string) {
      return {
        media: query,
        matches: query.includes("dark") ? (options.prefersDark ?? false) : false,
      };
    },
  };
  const documentObj = {
    documentElement,
    querySelectorAll(selector: string) {
      return selector === 'meta[name="theme-color"]' ? metaThemeColors : [];
    },
  };
  NodeVM.runInNewContext(extractBootScript(), {
    window: windowObj,
    document: documentObj,
  });
  return {
    isDark: classes.has("dark"),
    colorScheme: style.colorScheme,
    backgroundColor: style.backgroundColor,
    themeId: dataset.themeId,
    themeSelected: dataset.themeSelected,
    bootVars: Object.fromEntries(styleProperties),
    metaThemeColor: metaThemeColors[0]?.content ?? "",
  };
}

describe("index.html theme boot script catalog parity", () => {
  it("contains every APP_THEME_CATALOG theme and reserved ID with matching splash tokens", () => {
    const script = extractBootScript();
    const palettesMatch = script.match(
      /const BUILT_IN_THEME_PALETTES = (\{[\s\S]*?\n        \});/u,
    );
    const reservedMatch = script.match(/const RESERVED_THEME_IDS = (\[[\s\S]*?\n        \]);/u);
    expect(palettesMatch).not.toBeNull();
    expect(reservedMatch).not.toBeNull();

    const palettes = NodeVM.runInNewContext(`(${palettesMatch![1]})`) as Record<
      string,
      Record<string, Record<string, string>>
    >;
    const reserved = NodeVM.runInNewContext(`(${reservedMatch![1]})`) as string[];

    expect(new Set(reserved)).toEqual(RESERVED_THEME_IDS);
    expect(Object.keys(palettes).sort()).toEqual(APP_THEME_CATALOG.map((t) => t.id).sort());

    for (const theme of APP_THEME_CATALOG) {
      const bootEntry = palettes[theme.id];
      expect(bootEntry, theme.id).toBeDefined();
      const expectedModes = [
        theme.appearance,
        ...(theme.variants?.light && theme.appearance !== "light" ? (["light"] as const) : []),
        ...(theme.variants?.dark && theme.appearance !== "dark" ? (["dark"] as const) : []),
      ];
      expect(Object.keys(bootEntry!).sort(), theme.id).toEqual([...expectedModes].sort());
      for (const mode of expectedModes) {
        const colors = mode === theme.appearance ? theme.colors : theme.variants![mode]!;
        expect(bootEntry![mode], `${theme.id}:${mode}`).toEqual({
          background: colors.canvas,
          foreground: colors.text,
          accent: colors.accent,
          action: colors.messageAction,
          "action-foreground": colors.messageActionForeground,
          chrome: colors.chrome,
        });
      }
    }
  });

  it("boots parchment + light in light mode without falling back to dark or t3-chat", () => {
    const parchment = getThemeDefinition("parchment")!;
    const result = runBootScript({
      prefersDark: true,
      storage: {
        "t3code:theme": "parchment",
        "t3code:theme-appearance-mode": "light",
      },
    });
    expect(result.themeId).toBe("parchment");
    expect(result.isDark).toBe(false);
    expect(result.colorScheme).toBe("light");
    expect(result.backgroundColor).toBe(parchment.colors.chrome);
  });

  it("boots dark-only workbench themes like tokyo-night in dark mode even without an explicit mode key", () => {
    const tokyoNight = getThemeDefinition("tokyo-night")!;
    const result = runBootScript({
      prefersDark: false,
      storage: {
        "t3code:theme": "tokyo-night",
      },
    });
    expect(result.themeId).toBe("tokyo-night");
    expect(result.isDark).toBe(true);
    expect(result.colorScheme).toBe("dark");
    expect(result.backgroundColor).toBe(tokyoNight.colors.chrome);
  });

  it("boots a fresh install in Parchment, in the system's light or dark", () => {
    const parchment = getThemeDefinition("parchment")!;
    const light = runBootScript({ prefersDark: false, storage: {} });
    expect(light.themeId).toBe("parchment");
    expect(light.isDark).toBe(false);
    expect(light.backgroundColor).toBe(parchment.colors.chrome);
    const dark = runBootScript({ prefersDark: true, storage: {} });
    expect(dark.themeId).toBe("parchment");
    expect(dark.isDark).toBe(true);
    expect(dark.backgroundColor).toBe(parchment.variants!.dark!.chrome);
  });

  it("keeps the stock look for someone who picked it, or whose theme is gone", () => {
    for (const picked of ["system", "deleted-theme"]) {
      const result = runBootScript({ prefersDark: true, storage: { "t3code:theme": picked } });
      expect(result.themeId).toBeUndefined();
      expect(result.isDark).toBe(true);
    }
  });
});

describe("single-source-of-truth theme wiring", () => {
  it("does not run legacy appearanceRuntime startup hijack or preload reverse-import", () => {
    const mainSource = NodeFS.readFileSync(NodePath.join(srcDir, "main.tsx"), "utf8");
    expect(mainSource).not.toContain("initializeAppearanceStartup");
    expect(mainSource).toContain("t3code:appearance-startup-ready");

    const preloadSource = NodeFS.readFileSync(
      NodePath.join(repoRoot, "apps", "desktop", "src", "preload.ts"),
      "utf8",
    );
    expect(preloadSource).not.toContain("mergeLegacyAppearanceLocalStorage");
    expect(preloadSource).not.toContain("GET_LEGACY_APPEARANCE_IMPORT_CHANNEL");

    const panelSource = NodeFS.readFileSync(
      NodePath.join(srcDir, "components", "settings", "AppearanceSettingsPanel.tsx"),
      "utf8",
    );
    expect(panelSource).not.toContain("AppearanceCustomizationManager");
  });
});

describe("useTheme runtime DOM parity and dark code surface tokens", () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const originalRequestAnimationFrame = globalThis.requestAnimationFrame;

  afterEach(() => {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.getComputedStyle = originalGetComputedStyle;
    globalThis.requestAnimationFrame = originalRequestAnimationFrame;
  });

  it("keeps html.dark, colorScheme, themeId, and dark code tokens locked to useTheme and self-heals DOM drift", async () => {
    const store = new Map<string, string>();
    const classes = new Set<string>();
    const dataset: Record<string, string | undefined> = {};
    const props = new Map<string, string>();
    const style = {
      backgroundColor: "",
      colorScheme: "",
      setProperty(name: string, value: string) {
        props.set(name, value);
      },
      removeProperty(name: string) {
        props.delete(name);
      },
      getPropertyValue(name: string) {
        return props.get(name) ?? "";
      },
    };
    const root = {
      dataset,
      style,
      offsetHeight: 0,
      classList: {
        add(name: string) {
          classes.add(name);
        },
        remove(name: string) {
          classes.delete(name);
        },
        toggle(name: string, force?: boolean) {
          if (force === true) classes.add(name);
          else if (force === false) classes.delete(name);
          else if (classes.has(name)) classes.delete(name);
          else classes.add(name);
          return classes.has(name);
        },
        contains(name: string) {
          return classes.has(name);
        },
      },
    };
    const body = { style: { backgroundColor: "" } };
    const localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    const stubWindow = {
      localStorage,
      matchMedia: (query: string) => ({
        media: query,
        matches: query.includes("dark"),
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const stubDocument = {
      documentElement: root,
      body,
      head: { append: () => {} },
      createElement: () => ({
        name: "",
        setAttribute: () => {},
      }),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    globalThis.window = stubWindow as unknown as Window & typeof globalThis;
    globalThis.document = stubDocument as unknown as Document;
    globalThis.getComputedStyle = (() => ({
      backgroundColor: "",
      getPropertyValue: (name: string) => props.get(name) ?? "",
    })) as unknown as typeof getComputedStyle;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    }) as typeof requestAnimationFrame;

    const { setTheme, setAppearanceMode, getThemeSnapshot } = await import("./hooks/useTheme");
    const parchment = getThemeDefinition("parchment")!;

    // Nothing picked yet: Parchment, in this system's dark.
    expect(getThemeSnapshot()).toMatchObject({
      theme: "parchment",
      resolvedTheme: "dark",
      appearanceMode: "system",
    });
    expect(root.dataset.themeId).toBe("parchment");

    expect(setTheme("parchment")).toBe(true);
    expect(setAppearanceMode("light")).toBe(true);
    expect(getThemeSnapshot().resolvedTheme).toBe("light");
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.style.colorScheme).toBe("light");
    expect(root.dataset.themeId).toBe("parchment");
    expect(props.get("--app-theme-canvas")).toBe(parchment.colors.canvas);
    expect(props.get("--app-theme-dark-code-background")).toBe(
      parchment.variants!.dark!.codeBackground,
    );

    // Simulate external DOM drift (e.g., stale dark flag) and verify re-asserting "light" heals it.
    root.classList.toggle("dark", true);
    root.style.colorScheme = "dark";
    expect(setAppearanceMode("light")).toBe(true);
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.style.colorScheme).toBe("light");
    expect(props.get("--app-theme-canvas")).toBe(parchment.colors.canvas);

    // Stock theme clears themeId and --app-theme-canvas (never falls back to t3-chat),
    // while keeping standard dark code surface tokens populated for codeTheme="dark".
    expect(setTheme("system")).toBe(true);
    expect(root.dataset.themeId).toBeUndefined();
    expect(props.get("--app-theme-canvas")).toBeUndefined();
    expect(props.get("--app-theme-dark-code-background")).toBe(
      toCanonicalThemeColor(T3_CODE_DARK_THEME_COLORS.codeBackground),
    );
  });
});
