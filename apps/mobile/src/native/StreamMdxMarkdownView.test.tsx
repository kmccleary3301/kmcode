// oxlint-disable t3code/no-mock-soup-in-tests -- react-native, react-native-webview, and react-native-reanimated have no test build; these tests preserve Markdown integration behavior.
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

const mockedNativeCalls: Array<{ markdown: string; streaming?: boolean }> = [];

vi.mock("react-native", () => {
  const mk = (tag: string) =>
    React.forwardRef<HTMLElement, Record<string, unknown>>((props, ref) => {
      const {
        children,
        onPress,
        testID,
        accessibilityLabel,
        accessibilityState,
        onAccessibilityAction,
        style: _style,
        ...rest
      } = props;
      return React.createElement(
        tag,
        {
          ref,
          "data-testid": testID,
          "aria-label": accessibilityLabel,
          "aria-selected": (accessibilityState as { selected?: boolean } | undefined)?.selected,
          onClick: typeof onPress === "function" ? onPress : undefined,
          onKeyDown: (event: React.KeyboardEvent) => {
            if (typeof onAccessibilityAction === "function" && event.key === "ArrowLeft") {
              onAccessibilityAction({ nativeEvent: { actionName: "decrement" } });
            }
          },
          ...rest,
        },
        children as React.ReactNode,
      );
    });

  return {
    View: mk("div"),
    Text: mk("span"),
    Pressable: mk("button"),
    ScrollView: mk("div"),
    Image: mk("img"),
    Platform: {
      OS: process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios",
      select: (s: Record<string, unknown>) => s.default,
    },
    StyleSheet: { hairlineWidth: 1, create: <T,>(styles: T) => styles, flatten: (s: unknown) => s },
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => false,
      addEventListener: () => ({ remove: () => {} }),
    },
    AppState: {
      currentState: "active",
      addEventListener: () => ({ remove: () => {} }),
    },
    useColorScheme: () => "light",
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  };
});

vi.mock("../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./WidgetPlotInk", () => ({ WidgetPlotInk: () => null }));

vi.mock("react-native-webview", () => ({
  WebView: () => null,
}));

vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div> },
  ReduceMotion: { Never: "never" },
  Easing: { bezier: () => null },
  cubicBezier: () => null,
  linear: () => null,
  useReducedMotion: () => false,
}));

vi.mock("../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../components/ui/Motion", () => ({
  swapStyle: () => null,
  MotionSwap: (props: { value: string; children: (value: string) => React.ReactNode }) =>
    props.children(props.value),
  useMobileMotion: () => ({ reduced: false, enter: 200, exit: 160 }),
}));

vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeAppearance: "light" as const,
    themeVariables: {
      "--color-thread-canvas": "#fff8ec",
      "--color-screen": "#fff8ec",
      "--color-card": "#f9f0de",
      "--color-foreground-muted": "#735f48",
      "--color-border": "#dfd0bf",
      "--color-primary-text": "#884124",
      "--color-warning-foreground": "#804000",
      "--color-update-foreground": "#18794e",
      "--color-danger-foreground": "#af2716",
    },
    mathRenderingEnabled: true,
    transcriptStyle: "minimal",
  }),
}));

vi.mock("./SelectableMarkdownText", () => ({
  SelectableMarkdownText: (props: { markdown: string; streaming?: boolean }) => {
    mockedNativeCalls.push({ markdown: props.markdown, streaming: props.streaming });
    return React.createElement(
      "div",
      {
        "data-testid": "km-native-selectable-markdown",
        "data-streaming": String(Boolean(props.streaming)),
      },
      props.markdown,
    );
  },
}));

vi.mock("./HighlightedCodeBlock", () => ({
  HighlightedCodeBlock: (props: { code: string; language: string }) =>
    React.createElement(
      "pre",
      { "data-testid": "km-highlighted-code", "data-lang": props.language },
      props.code,
    ),
}));

vi.mock("./MermaidCodeBlock", () => ({
  MermaidCodeBlock: (props: { code: string }) =>
    React.createElement("div", { "data-testid": "km-mermaid-diagram" }, props.code),
}));

import { needsStreamMdx, StreamMdxMarkdownView } from "./StreamMdxMarkdownView";

const SAMPLE_STYLE: NativeMarkdownTextStyle = {
  color: "#111111",
  strongColor: "#000000",
  mutedColor: "#666666",
  linkColor: "#0969da",
  inlineCodeColor: "#111111",
  codeColor: "#111111",
  codeBackgroundColor: "#f3f4f6",
  codeBlockBackgroundColor: "#f6f8fa",
  fileTextColor: "#0969da",
  quoteMarkerColor: "#d0d7de",
  dividerColor: "#d0d7de",
  fontSize: 15,
  lineHeight: 22,
  fontFamily: "System",
  headingFontFamily: "System",
  boldFontFamily: "System",
  monoFontFamily: "Menlo",
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  mockedNativeCalls.length = 0;
  vi.unstubAllGlobals();
});

describe("needsStreamMdx", () => {
  it("detects registered widgets in prose but ignores code fences", () => {
    expect(needsStreamMdx("Plain **markdown** with $x^2$")).toBe(false);
    expect(needsStreamMdx("<p>Some <mark>text</mark></p>")).toBe(true);
    expect(needsStreamMdx("~~~tsx-preview\nexport default () => 42\n~~~")).toBe(true);
    expect(needsStreamMdx("````md\n```tsx-preview\n<div/>\n```\n````")).toBe(false);
    expect(needsStreamMdx('```tsx\n<Plot title="Example" />\n```')).toBe(false);
    expect(needsStreamMdx('Intro\n\n<MetricGrid title="Stats" items={[]} />')).toBe(true);
    expect(needsStreamMdx('<ApertureFigure title="Chart">\nDetails\n</ApertureFigure>')).toBe(true);
  });
});

describe("needsStreamMdx registered component edge cases", () => {
  it("only switches for registered components outside code fences", () => {
    expect(needsStreamMdx('<UnknownWidget title="Example" />')).toBe(false);
    expect(needsStreamMdx('Text before <MetricGrid title="Stats" items={[]} /> after')).toBe(true);
  });
});

describe("StreamMdxMarkdownView KM mobile integration", () => {
  it("renders native markdown blocks via SelectableMarkdownText and preserves widget state while streaming", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const initialMarkdown = [
      "Streaming analysis with $E = mc^2$.",
      "",
      '<Simulation title="Frame Budget" formula="linear" parameters={[{"id":"parse","label":"Parse","min":1,"max":10,"step":1,"initial":2,"unit":"ms"}]} />',
      "",
      "Tail paragraph still *writing",
    ].join("\n");

    act(() => {
      root!.render(
        <StreamMdxMarkdownView markdown={initialMarkdown} streaming textStyle={SAMPLE_STYLE} />,
      );
    });

    // Ordinary markdown prose delegated to KM's native SelectableMarkdownText (RaTeX + native selection!)
    const nativeBlocks = container.querySelectorAll(
      '[data-testid="km-native-selectable-markdown"]',
    );
    expect(nativeBlocks.length).toBeGreaterThanOrEqual(2);
    expect(nativeBlocks[0]?.textContent).toContain("E = mc^2");

    // Simulation widget mounted natively and starts at 2.00
    const outputBefore = container.querySelector('[data-testid="stream-mdx-sim-output"]');
    expect(outputBefore?.textContent).toBe("2.00");

    // User interacts with the Simulation widget while streaming is active
    const incButton = container.querySelector(
      '[data-testid="stream-mdx-sim-inc-parse"]',
    ) as HTMLButtonElement | null;
    expect(incButton).not.toBeNull();
    act(() => {
      incButton!.click();
      incButton!.click();
    });
    expect(container.querySelector('[data-testid="stream-mdx-sim-output"]')?.textContent).toBe(
      "4.00",
    );

    // More markdown streams in below -> Simulation widget MUST keep its interactive state (4.00)!
    const nextMarkdown = `${initialMarkdown}* and now **more details** arrive.\n\n<MetricGrid title="Summary" items={[{"label":"Status","value":"OK","tone":"positive"}]} />`;
    act(() => {
      root!.render(
        <StreamMdxMarkdownView
          markdown={nextMarkdown}
          streaming={false}
          textStyle={SAMPLE_STYLE}
        />,
      );
    });

    expect(container.querySelector('[data-testid="stream-mdx-sim-output"]')?.textContent).toBe(
      "4.00",
    );
    expect(container.querySelector('[data-testid="stream-mdx-widget-metric-grid"]')).not.toBeNull();
  });

  it("renders the Appearance examples through the restricted widget registry", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    const view = createRoot(container);
    root = view;
    const markdown = [
      '<MetricGrid title={"Budget"} items={[{"label":"Spent","value":"$6,840","trend":[8,4,6]}]} />',
      '<Progress label="Budget used" value={6840} max={10000} segments={20} />',
      '<DataTable columns={[{"key":"name","label":"Category","role":"identifier"},{"key":"value","label":"Spend","role":"primary"}]} rows={[{"name":"Storage","value":"$2,720"}]} />',
      '<LineChart title={"Spending forecast"} format="currency" data={[{"label":"Now","value":6840},{"label":"+3","value":7694,"tone":"warning"},{"label":"+6","value":8655}]} />',
    ].join("\n\n");
    act(() => view.render(<StreamMdxMarkdownView markdown={markdown} textStyle={SAMPLE_STYLE} />));
    expect(container.textContent).toContain("$6,840");
    expect(container.textContent).toContain("Storage");
    expect(container.textContent).toContain("Spending forecast");
    expect(container.textContent).toContain("$8,655");
    expect(container.textContent).toContain("Budget used");
    const chart = container.querySelector('button[aria-label="Spending forecast"]');
    expect(chart).not.toBeNull();
    act(() => {
      chart?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(container.textContent).toContain("$7,694");
    expect(container.textContent).not.toMatch(/<(MetricGrid|Progress|DataTable|LineChart)/);
  });

  it("keeps composed metrics, chart inspection and progress inside the same native report", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    const view = createRoot(container);
    root = view;
    const markdown = [
      '<Widget title="Release check" status="Canary">',
      '<AreaChart title="Latency" unit="ms" data={[{"label":"Start","value":144},{"label":"Midpoint","value":135},{"label":"Now","value":82}]} />',
      '<MetricGroup items={[{"label":"Requests","value":"1,426","delta":"+18.8%","trend":[5,8,9]}]} />',
      '<Progress label="Observation window" value={24} max={30} />',
      "</Widget>",
    ].join("\n\n");
    act(() => view.render(<StreamMdxMarkdownView markdown={markdown} textStyle={SAMPLE_STYLE} />));
    expect(container.textContent).toContain("Release check");
    expect(container.textContent).toContain("1,426");
    expect(container.textContent).toContain("80%");
    expect(container.textContent).not.toMatch(/<(Widget|AreaChart|MetricGroup|Progress)/);
    const plot = container.querySelector('button[aria-label="Latency"]');
    expect(plot).not.toBeNull();
    expect(container.textContent).not.toContain("Midpoint");
    act(() => {
      plot?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(container.textContent).toContain("Midpoint");
    expect(container.textContent).toContain("135");
  });

  it("runs only a closed preview on request and requires new consent after an edit", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    const view = createRoot(container);
    root = view;
    const code = "```tsx-preview\nexport default () => <b>One</b>";
    const show = (markdown: string) =>
      act(() =>
        view.render(<StreamMdxMarkdownView markdown={markdown} textStyle={SAMPLE_STYLE} />),
      );
    const active = () => container?.querySelector('[data-testid="stream-mdx-isolated-preview"]');
    await show(code);
    expect(container.textContent).not.toContain("Run preview");
    await show(`${code}\n\`\`\``);
    expect(active()).toBeNull();
    const button = () => container?.querySelector("button");
    expect(button()?.textContent).toBe("Run preview");
    await act(() => button()?.click());
    expect(active()).toBeTruthy();
    await show(`${code}\n\`\`\`\n\nMore text`);
    expect(active()).toBeTruthy();
    await show(`${code.replace("One", "Two")}\n\`\`\``);
    expect(active()).toBeNull();
    expect(button()?.textContent).toBe("Run preview");
  });

  it("rejects malicious component props and keeps them literal under default restricted policy", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    const malicious = '<MetricGrid title={alert(1)} onPress="evil()" items={[]} />';
    act(() => {
      root!.render(
        <StreamMdxMarkdownView markdown={malicious} streaming={false} textStyle={SAMPLE_STYLE} />,
      );
    });

    expect(container.querySelector('[data-testid="stream-mdx-widget-metric-grid"]')).toBeNull();
  });
});
