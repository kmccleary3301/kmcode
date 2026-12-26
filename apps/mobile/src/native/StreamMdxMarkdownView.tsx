import { useMinimalThreadMarkdown, threadCodeMetrics } from "./CodeBlockFrame";
import { useMemo } from "react";
import { Platform } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { WebView } from "react-native-webview";
import {
  PlotInkProvider,
  StreamingMarkdown,
  createBuiltInWidgets,
  parseIsolatedPreviewFence,
  type ContentComponentsMap,
  type MobileMarkdownComponents,
  type MobileMarkdownTheme,
} from "@stream-mdx/react-native";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { MOBILE_FONT_FAMILIES } from "../lib/fontFamilies";
import { codeLineHeight } from "../lib/typography";
import { HighlightedCodeBlock } from "./HighlightedCodeBlock";
import { WidgetPlotInk } from "./WidgetPlotInk";
import { MermaidCodeBlock } from "./MermaidCodeBlock";
import { RunnablePreview } from "./RunnablePreview";
import { SelectableMarkdownText } from "./SelectableMarkdownText";
import type { SelectableMarkdownTextProps } from "./SelectableMarkdownText.types";
import { codeFenceRenderer, fencedCodeMarkdown, previewSourceLanguage } from "./codeBlockMarkdown";

async function loadDmSansPreviewFont() {
  return (await import("./previewFont")).dmSansFaces;
}

const BUILT_IN_WIDGETS: ContentComponentsMap = createBuiltInWidgets();
const REGISTERED_WIDGET_NAMES = new Set(Object.keys(BUILT_IN_WIDGETS));

// Leave ordinary Markdown and HTML examples inside code fences on the fast native path.
export function needsStreamMdx(markdown: string): boolean {
  if (!markdown.includes("<") && !markdown.includes("-preview")) return false;
  let closeFence: RegExp | undefined;

  for (const rawLine of markdown.split(/\r?\n/u)) {
    const trimmed = rawLine.trimStart();
    if (closeFence) {
      if (closeFence.test(trimmed)) closeFence = undefined;
      continue;
    }
    const fence = /^(`{3,}|~{3,})\s*(\S*)/.exec(trimmed);
    if (fence) {
      if (/^(?:jsx|tsx|react|mdx|html|d3|three|stream-mdx)-preview$/i.test(fence[2]!)) return true;
      closeFence = new RegExp(`^${fence[1]![0]}{${fence[1]!.length},}[ \\t]*$`);
      continue;
    }
    if (/<(?:mark|svg|div|span|p|table|section|figure|article|style)(?=[\s/>])/i.test(trimmed)) {
      return true;
    }
    const matches = rawLine.matchAll(/<([A-Z][\w-]*)(?=[\s/>]|$)/g);
    for (const match of matches) {
      if (REGISTERED_WIDGET_NAMES.has(match[1]!)) {
        return true;
      }
    }
  }
  return false;
}

export interface StreamMdxMarkdownViewProps extends SelectableMarkdownTextProps {
  /** Optional extra validated restricted contentComponents registered via defineContentComponent. */
  readonly contentComponents?: ContentComponentsMap;
}

/**
 * KM Code mobile consumer of `@stream-mdx/react-native`; custom renderers stay native and
 * interactive while content streams.
 */
export function StreamMdxMarkdownView(props: StreamMdxMarkdownViewProps) {
  const minimal = useMinimalThreadMarkdown();
  const { themeAppearance, themeVariables, mathRenderingEnabled } = useAppearancePreferences();
  const reducedMotion = useReducedMotion();
  const mathEnabled = mathRenderingEnabled && !props.userMessage;

  const contentComponents = useMemo<ContentComponentsMap>(
    () =>
      props.contentComponents
        ? { ...BUILT_IN_WIDGETS, ...props.contentComponents }
        : BUILT_IN_WIDGETS,
    [props.contentComponents],
  );

  const theme = useMemo<Partial<MobileMarkdownTheme>>(
    () => ({
      appearance: themeAppearance,
      backgroundColor:
        themeVariables[Platform.OS === "android" ? "--color-thread-canvas" : "--color-screen"],
      surfaceColor: themeVariables["--color-card"],
      accentColor: themeVariables["--color-primary-text"],
      successColor: themeVariables["--color-update-foreground"],
      dangerColor: themeVariables["--color-danger-foreground"],
      warningColor: themeVariables["--color-warning-foreground"],
      textColor: props.textStyle.color,
      strongColor: props.textStyle.strongColor,
      mutedColor: themeVariables["--color-foreground-muted"],
      linkColor: props.textStyle.linkColor,
      codeTextColor: props.textStyle.codeColor,
      codeBackgroundColor: props.textStyle.codeBlockBackgroundColor,
      inlineCodeColor: props.textStyle.inlineCodeColor,
      inlineCodeBackgroundColor: props.textStyle.codeBackgroundColor,
      borderColor: themeVariables["--color-border"],
      quoteBorderColor: props.textStyle.quoteMarkerColor,
      selectionColor: props.textStyle.selectionColor,
      fontSize: props.textStyle.fontSize,
      lineHeight: props.textStyle.lineHeight,
      fontFamily: props.textStyle.fontFamily,
      ...(props.textStyle.fontFamily === MOBILE_FONT_FAMILIES["dm-sans"].regular && {
        loadPreviewFont: loadDmSansPreviewFont,
      }),
      boldFontFamily: props.textStyle.boldFontFamily,
      headingFontFamily: props.textStyle.headingFontFamily,
      monoFontFamily: props.textStyle.monoFontFamily,
      ...(props.textStyle.headingFontSizes && props.textStyle.headingFontSizes.length >= 6
        ? {
            headingFontSizes: [
              props.textStyle.headingFontSizes[0]!,
              props.textStyle.headingFontSizes[1]!,
              props.textStyle.headingFontSizes[2]!,
              props.textStyle.headingFontSizes[3]!,
              props.textStyle.headingFontSizes[4]!,
              props.textStyle.headingFontSizes[5]!,
            ] as const,
          }
        : {}),
    }),
    [props.textStyle, themeAppearance, themeVariables],
  );

  const components = useMemo<MobileMarkdownComponents>(
    () => ({
      // oxlint-disable-next-line react/no-unstable-nested-components -- Stream MDX calls this renderer as a callback, not a React component.
      nativeMarkdownBlock: ({ markdown, streaming }) => (
        <SelectableMarkdownText {...props} markdown={markdown} streaming={streaming} />
      ),
      // oxlint-disable-next-line react/no-unstable-nested-components -- Stream MDX calls this renderer as a callback, not a React component.
      code: ({ block, code, language, isFinalized, theme: resolvedTheme }) => {
        const info = block.payload.meta?.meta;
        const preview =
          isFinalized && language.endsWith("-preview") && !props.userMessage
            ? parseIsolatedPreviewFence(language, typeof info === "string" ? info : "", code)
            : null;
        if (preview) {
          return (
            <RunnablePreview key={preview.revision} payload={preview} theme={resolvedTheme}>
              <SelectableMarkdownText
                {...props}
                markdown={fencedCodeMarkdown(code, previewSourceLanguage(language))}
                streaming={false}
              />
            </RunnablePreview>
          );
        }
        const renderer = codeFenceRenderer(language, mathEnabled);
        if (renderer.kind === "mermaid" && isFinalized) {
          return <MermaidCodeBlock code={code} textStyle={props.textStyle} />;
        }
        if (renderer.kind === "highlight") {
          return (
            <HighlightedCodeBlock
              code={code}
              fence={language}
              language={renderer.language}
              complete={isFinalized}
              scheme={themeAppearance}
              textStyle={props.textStyle}
              codeStyle={{
                color: props.textStyle.codeColor,
                backgroundColor: props.textStyle.codeBlockBackgroundColor,
                fontFamily: props.textStyle.monoFontFamily,
                fontSize: props.textStyle.fontSize * 0.9,
                lineHeight: codeLineHeight(props.textStyle.fontSize),
                ...(minimal ? threadCodeMetrics(props.textStyle.fontSize) : {}),
                borderRadius: 8,
                borderColor: props.textStyle.dividerColor,
                borderWidth: 1,
                padding: 12,
              }}
            />
          );
        }
        return (
          <SelectableMarkdownText
            {...props}
            markdown={fencedCodeMarkdown(code, previewSourceLanguage(language))}
            streaming={!isFinalized}
          />
        );
      },
    }),
    [props, mathEnabled, themeAppearance, minimal],
  );

  const engines = useMemo(
    () => ({
      mermaid: {
        id: "km-native-mermaid",
        render: ({ code, isFinalized }: { readonly code: string; readonly isFinalized: boolean }) =>
          isFinalized ? (
            <MermaidCodeBlock code={code} textStyle={props.textStyle} />
          ) : (
            <SelectableMarkdownText
              {...props}
              markdown={`\`\`\`mermaid\n${code}\n\`\`\``}
              streaming
            />
          ),
      },
    }),
    [props],
  );

  return (
    <PlotInkProvider value={WidgetPlotInk}>
      <StreamingMarkdown
        content={props.markdown}
        streaming={props.streaming === true}
        contentPolicy="restricted"
        contentComponents={contentComponents}
        components={components}
        engines={engines}
        isolatedPreview={{ enabled: false, WebViewComponent: WebView }}
        features={{
          tables: true,
          math: mathEnabled,
          html: true,
          callouts: true,
          footnotes: true,
        }}
        theme={theme}
        colorScheme={themeAppearance}
        reducedMotion={reducedMotion}
        selectable
        onLinkPress={props.onLinkPress}
        onImagePress={props.onImagePress}
        testID="km-stream-mdx-markdown-view"
      />
    </PlotInkProvider>
  );
}
