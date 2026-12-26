import { useGT } from "gt-react-native";
import Animated from "react-native-reanimated";
import { fadeStyle, MotionSwap, FADE_IN, FADE_OUT } from "../../../../components/ui/Motion";
import { useEffect, useState } from "react";
import { ScrollView, type StyleProp, type TextStyle, View } from "react-native";
import { useReduceMotionEnabled } from "../../../../lib/appState";
import type { TranscriptStyle } from "../../../../lib/transcriptStyle";

import { AppText as Text } from "../../../../components/ui/AppText";
import {
  resolveMarkdownFontSizes,
  resolveMobileCodeSurface,
} from "../../../../lib/appearancePreferences";

import { getMobileTerminalTheme } from "../../../terminal/terminalTheme";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";

export function AppearancePreviewSeparator() {
  return <View className="h-hairline bg-separator" />;
}

export function TextAppearancePreview(props: { readonly fontSize: number }) {
  const sizes = resolveMarkdownFontSizes(props.fontSize);
  const gt = useGT();
  const { messageFontFamily, monoFontFamily, appearance } = useAppearancePreferences();
  return (
    <View className="gap-2 p-4">
      <AppTextLabel text={gt`What changed?`} size={props.fontSize} />
      <Text
        style={{
          fontSize: sizes.m,
          lineHeight: sizes.bodyLineHeight,
          fontFamily: messageFontFamily,
        }}
      >
        {gt`The editor now saves your draft when you switch tabs.`}
      </Text>
      <Text
        className="text-primary-text"
        style={{
          fontFamily: monoFontFamily,
          fontSize: appearance.isCodeFontSizeCustom
            ? appearance.codeFontSize
            : sizes.codeBlockFontSize,
        }}
      >
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- This is sample code inside an appearance preview, not UI copy. */}
        await saveDraft(text);
      </Text>
    </View>
  );
}

function AppTextLabel({ text, size }: { readonly text: string; readonly size: number }) {
  return (
    <View className="self-end rounded-xl bg-user-bubble px-3 py-2">
      <Text className="text-user-bubble-foreground" style={{ fontSize: size }}>
        {text}
      </Text>
    </View>
  );
}

export function ConversationAppearancePreview(props: {
  readonly fontSize: number;
  readonly messageFontFamily: string;
  readonly transcriptStyle: TranscriptStyle;
  readonly replayKey: number;
}) {
  const gt = useGT();
  const reduced = useReduceMotionEnabled();
  const { monoFontFamily, appearance, motion, density } = useAppearancePreferences();
  const [stage, setStage] = useState(3);
  const manual = reduced || motion === "immediate";
  const play = !manual && props.replayKey > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Replay owns one timer, restarted for mode or replay changes and cancelled on unmount.
  useEffect(() => {
    if (!play) return;
    // oxlint-disable-next-line react/set-state-in-effect -- The preview resets its timed sequence after the new replay commits.
    setStage(0);
    let next = 0;
    const advance = () => {
      next += 1;
      setStage(next);
      if (next < 3) timer = setTimeout(advance, 480);
    };
    let timer = setTimeout(advance, 480);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Replay key and motion mode intentionally restart this timed preview.
  }, [play, props.replayKey]);
  const visible = manual ? (props.replayKey + 3) % 4 : play ? stage : 3;
  const terminal = props.transcriptStyle === "terminal";
  const body = {
    fontFamily: props.messageFontFamily,
    fontSize: props.fontSize,
    lineHeight: Math.round(props.fontSize * 1.45),
  };
  const code = {
    fontFamily: monoFontFamily,
    fontSize: appearance.codeFontSize,
    lineHeight: Math.ceil(appearance.codeFontSize * 1.5),
  };
  const open =
    terminal ||
    props.transcriptStyle === "minimal-plus" ||
    (props.transcriptStyle === "km" && visible === 2);
  return (
    <View
      className="p-4"
      style={{ gap: density === "generous" ? 16 : density === "compact" ? 8 : 12 }}
    >
      <AppTextLabel text={gt`Why did the build fail?`} size={props.fontSize} />
      <Animated.View aria-hidden={visible < 1} style={fadeStyle(visible >= 1)}>
        <MotionSwap value={visible <= 1 ? gt`Thinking…` : gt`Checked the build log`}>
          {(label) => (
            <Text className="text-foreground-muted" textRole="footnote">
              {label}
            </Text>
          )}
        </MotionSwap>
      </Animated.View>
      <Animated.View
        aria-hidden={visible < 2}
        style={fadeStyle(visible >= 2)}
        className={
          terminal || props.transcriptStyle === "km" ? "gap-1 rounded-xl bg-subtle p-3" : "gap-1"
        }
      >
        <MotionSwap
          value={
            terminal ? "$ pnpm build" : visible <= 2 ? gt`Running pnpm build…` : gt`Ran pnpm build`
          }
        >
          {(label) => (
            <Text className="text-foreground-muted" style={code}>
              {label}
            </Text>
          )}
        </MotionSwap>
        {open ? (
          <Animated.View entering={FADE_IN} exiting={FADE_OUT}>
            <Text style={code} className="text-foreground">
              {/* oxlint-disable-next-line t3code/no-untranslated-copy -- This is sample diagnostic text inside an appearance preview, not UI copy. */}
              TS2304: Cannot find name 'draft'.
            </Text>
          </Animated.View>
        ) : null}
      </Animated.View>
      <Animated.View aria-hidden={visible !== 3} className="gap-2" style={fadeStyle(visible === 3)}>
        <Text
          style={body}
        >{gt`The editor was missing an import. I added it and the build passed.`}</Text>
        <Text className="text-primary-text" style={code}>
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- This is sample code inside an appearance preview, not UI copy. */}
          {'import { draft } from "./state";'}
        </Text>
      </Animated.View>
    </View>
  );
}

export function TerminalAppearancePreview(props: { readonly fontSize: number }) {
  const { themeAppearance: scheme, themeId, monoFontFamily } = useAppearancePreferences();
  const theme = getMobileTerminalTheme(themeId, scheme);
  const lineHeight = Math.round(props.fontSize * 1.6);
  const lineStyle = {
    fontFamily: monoFontFamily,
    fontSize: props.fontSize,
    lineHeight,
  } as const;
  const span = (color: string, extra?: TextStyle): StyleProp<TextStyle> => [
    lineStyle,
    { color, ...extra },
  ];

  return (
    <View className="p-4">
      <Text style={span(theme.foreground)}>
        <Text style={span(theme.palette[2])}>→ </Text>
        <Text style={span(theme.palette[6])}>t3code </Text>
        <Text style={span(theme.palette[4])}>git:(</Text>
        <Text style={span(theme.palette[1])}>main</Text>
        <Text style={span(theme.palette[4])}>)</Text>
        <Text style={span(theme.palette[3])}> ✗</Text>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        <Text style={span(theme.foreground)}> vpr dev</Text>
      </Text>
      <Text style={span(theme.foreground)}>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        <Text style={span(theme.palette[2])}>VITE v7.1.1</Text>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        <Text style={span(theme.mutedForeground)}> ready in</Text>
        <Text style={span(theme.foreground)}> 1.24s</Text>
      </Text>
      <Text style={span(theme.foreground)}>
        <Text style={span(theme.palette[2])}>→ </Text>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        <Text style={span(theme.mutedForeground)}>Local: </Text>
        <Text style={span(theme.palette[6], { textDecorationLine: "underline" })}>
          http://127.0.0.1:5173/
        </Text>
      </Text>
      <Text style={span(theme.foreground)}>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        <Text style={span(theme.palette[2])}>✓ 85 passed</Text>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        <Text style={span(theme.palette[3])}> △ 2 warnings</Text>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        <Text style={span(theme.palette[1])}> ✗ 0 failed</Text>
      </Text>
      <Text style={span(theme.foreground)}>
        <Text style={span(theme.background, { backgroundColor: theme.palette[2] })}>
          {" READY "}
        </Text>
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- sample terminal output */}
        <Text style={span(theme.mutedForeground)}> watching for changes</Text>{" "}
        <Text style={span(theme.cursorForeground)}>▏</Text>
      </Text>
    </View>
  );
}

interface CodePreviewToken {
  readonly text: string;
  readonly keyword?: boolean;
}

interface CodePreviewLine {
  readonly id: string;
  readonly tokens: ReadonlyArray<CodePreviewToken>;
}

const CODE_PREVIEW_LINES: ReadonlyArray<CodePreviewLine> = [
  {
    id: "signature",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- sample code
    tokens: [{ text: "function", keyword: true }, { text: " formatUser(user) {" }],
  },
  {
    id: "body",
    tokens: [
      { text: "  " },
      { text: "return", keyword: true },
      // oxlint-disable-next-line t3code/no-untranslated-copy -- sample code
      { text: " `${user.name} <${user.email}>` // demonstrates how long lines behave" },
    ],
  },
  { id: "close", tokens: [{ text: "}" }] },
];

export function CodeAppearancePreview(props: {
  readonly fontSize: number;
  readonly wordBreak: boolean;
}) {
  const surface = resolveMobileCodeSurface(props.fontSize);
  const { monoFontFamily } = useAppearancePreferences();

  const lineNumber = (line: CodePreviewLine, index: number) => (
    <Text
      className="text-right text-icon-subtle"
      key={line.id}
      style={{
        fontFamily: monoFontFamily,
        fontSize: surface.lineNumberFontSize,
        lineHeight: surface.rowHeight,
        width: 22,
      }}
    >
      {index + 1}
    </Text>
  );

  const codeLine = (line: CodePreviewLine, wrap: boolean) => (
    <Text
      className="text-foreground"
      key={line.id}
      numberOfLines={wrap ? undefined : 1}
      style={{
        fontFamily: monoFontFamily,
        fontSize: surface.fontSize,
        lineHeight: surface.rowHeight,
      }}
    >
      {line.tokens.map((token) => (
        <Text
          key={token.text}
          className={token.keyword ? "text-md-link" : undefined}
          style={{
            fontFamily: monoFontFamily,
            fontSize: surface.fontSize,
            lineHeight: surface.rowHeight,
          }}
        >
          {token.text}
        </Text>
      ))}
    </Text>
  );

  if (props.wordBreak) {
    return (
      <View className="p-4">
        {CODE_PREVIEW_LINES.map((line, index) => (
          <View className="flex-row" key={line.id}>
            {lineNumber(line, index)}
            <View className="flex-1 pl-3">{codeLine(line, true)}</View>
          </View>
        ))}
      </View>
    );
  }

  return (
    <View className="flex-row p-4">
      <View>{CODE_PREVIEW_LINES.map((line, index) => lineNumber(line, index))}</View>
      <ScrollView
        horizontal
        contentContainerStyle={{ paddingLeft: 12 }}
        showsHorizontalScrollIndicator={false}
      >
        <View>{CODE_PREVIEW_LINES.map((line) => codeLine(line, false))}</View>
      </ScrollView>
    </View>
  );
}
