import {
  type ApprovalTextPart,
  approvalTextParts,
} from "@t3tools/client-runtime/state/thread-requests";
import type {
  ApprovalArgument,
  ApprovalEdit,
  ApprovalView,
} from "@t3tools/client-runtime/work-log/approval-view";
import { part as gtPart, plural, useGT } from "gt-react-native";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import {
  type ScrollViewInstance,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { EdgeFadeScroll } from "../../components/ui/EdgeFadeScroll";
import { useMobileMotion } from "../../components/ui/Motion";
import { PressScale } from "../../components/ui/PressScale";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { cn } from "../../lib/cn";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING } from "../../lib/easing";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { CommandCodeText } from "./thread-work-log";

/** Five lines of a request. */
const CLOSED_HEIGHT = 120;
const NO_LIMIT = 100_000;
const MAX_PROGRAMS = 8;

const isShort = (arg: ApprovalArgument) => arg.value.length <= 32 && !arg.value.includes("\n");
const shortFolder = (folder: string) => folder.replace(/^.+\/(?=[^/]+\/[^/]+\/?$)/u, "…/");

/** What an approval asks for, laid out to read: its own text, then where and what it runs. */
export function ApprovalRequestBody({
  view,
  mono,
}: {
  readonly view: ApprovalView;
  readonly mono: boolean;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { themeAppearance } = useAppearancePreferences();
  const inline = view.kind === "tool" ? [] : view.args.filter(isShort);
  const listed = view.args.filter((arg) => !inline.includes(arg));
  const { parts, tail, hiddenLength } = approvalTextParts(view.body);
  // Named characters keep their own warning color, which token colors would drown.
  const command =
    view.kind === "command" && parts.length === 1 && !parts[0]!.named ? parts[0]!.text : null;
  const lineCount = view.body.split("\n").length;
  return (
    <>
      {view.edits.length > 0 ? (
        <ApprovalBox>
          <ApprovalEdits edits={view.edits} />
        </ApprovalBox>
      ) : view.body ? (
        <ApprovalBox lineCount={lineCount}>
          {command === null ? (
            <ApprovalTextParts parts={parts} mono={mono} />
          ) : (
            <CommandCodeText
              className="text-sm leading-5"
              command={command}
              theme={themeAppearance}
            />
          )}
        </ApprovalBox>
      ) : null}
      {view.edits.length === 0 && hiddenLength > 0 ? (
        <>
          <Text className="font-sans text-xs leading-normal text-warning-foreground">
            {gt`${plural(
              { count: hiddenLength },
              {
                one: gtPart`… ${{ hidden: hiddenLength.toLocaleString(locale) }} character in the middle is not shown.`,
                other: gtPart`… ${{ hidden: hiddenLength.toLocaleString(locale) }} characters in the middle are not shown.`,
              },
            )} The text ends with:`}
          </Text>
          <ApprovalBox fromEnd>
            <ApprovalTextParts parts={tail} mono={mono} />
          </ApprovalBox>
        </>
      ) : null}
      {/* With the keyboard up there is room for one part of a long request. That is its text. */}
      <ApprovalFacts view={view} args={inline} />
      {listed.length > 0 ? (
        <ApprovalBox>
          <View className="gap-1.5">
            {listed.map((arg) => (
              <View key={arg.name}>
                <Text className="font-sans text-xs text-foreground-muted">{arg.name}</Text>
                <ApprovalTextParts parts={approvalTextParts(arg.value).parts} mono />
              </View>
            ))}
          </View>
        </ApprovalBox>
      ) : null}
      {!view.body && !view.path && view.edits.length === 0 && view.args.length === 0 ? (
        <Text className="font-sans text-sm text-foreground-muted">
          {gt`The agent sent no details.`}
        </Text>
      ) : null}
      {view.omitted > 0 ? (
        <Text className="font-sans text-xs leading-normal text-warning-foreground">
          {gt`${plural(
            { count: view.omitted },
            {
              one: gtPart`${{ omitted: view.omitted.toLocaleString(locale) }} more character is not shown.`,
              other: gtPart`${{ omitted: view.omitted.toLocaleString(locale) }} more characters are not shown.`,
            },
          )}`}
        </Text>
      ) : null}
    </>
  );
}

function ApprovalFacts({
  view,
  args,
}: {
  readonly view: ApprovalView;
  readonly args: ReadonlyArray<ApprovalArgument>;
}) {
  const gt = useGT();
  // A short command is its own summary.
  const programs = view.body.length > 120 || view.body.split("\n").length > 2 ? view.programs : [];
  if (!view.folder && programs.length === 0 && args.length === 0) return null;
  // What deletes, stops or publishes is never folded into the count.
  const shown = programs.filter((program, index) => program.careful || index < MAX_PROGRAMS);
  return (
    <View className="flex-row flex-wrap items-center gap-1">
      {view.folder ? (
        <View
          accessible
          accessibilityLabel={gt`Runs in ${{ folder: view.folder }}`}
          className="max-w-full flex-row items-center gap-1 pr-1"
        >
          <SymbolView name="folder" size={13} tintColorClassName="accent-icon-subtle" />
          <Text className="shrink font-sans text-xs text-foreground-muted" numberOfLines={1}>
            {shortFolder(view.folder)}
          </Text>
        </View>
      ) : null}
      {shown.map((program) => (
        <Text
          key={program.name}
          className={cn(
            "overflow-hidden rounded-md px-1.5 py-0.5 font-mono text-xs",
            program.careful
              ? "bg-warning text-warning-foreground"
              : "bg-subtle text-foreground-secondary",
          )}
        >
          {program.name}
        </Text>
      ))}
      {programs.length > shown.length ? (
        <Text className="font-sans text-xs text-foreground-muted">
          +{programs.length - shown.length}
        </Text>
      ) : null}
      {args.map((arg) => (
        <Text key={arg.name} className="px-1 font-sans text-xs text-foreground-muted">
          {arg.name}{" "}
          <Text className="font-mono text-xs text-foreground-secondary">{arg.value}</Text>
        </Text>
      ))}
    </View>
  );
}

/**
 * The request's own text, five lines of it until opened. The card around it scrolls then. When
 * `fromEnd` is set, the box shows its last lines.
 */
function ApprovalBox({
  children,
  lineCount = 1,
  fromEnd = false,
}: {
  readonly children: ReactNode;
  readonly lineCount?: number;
  readonly fromEnd?: boolean;
}) {
  const gt = useGT();
  const { reduced } = useMobileMotion();
  const { height: windowHeight } = useWindowDimensions();
  const box = useRef<ScrollViewInstance>(null);
  const content = useRef<ViewInstance>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The card measures itself before paint, or "Show all" would push it up after it lands.
  useLayoutEffect(() => {
    setHeight(content.current?.getBoundingClientRect().height ?? null);
  }, []);
  const clipped = !fromEnd && height !== null && height > CLOSED_HEIGHT + 1;
  const limit = useSharedValue(CLOSED_HEIGHT);
  const limitStyle = useAnimatedStyle(() => ({ maxHeight: limit.get() }));
  const toggle = () => {
    const timing = {
      duration: reduced ? 0 : MOBILE_MOTION.appear,
      easing: MOBILE_EASING.arrive,
    };
    // What lies beyond the screen comes and goes at once, or a long script would open in a frame.
    const seen = Math.min(height ?? 0, windowHeight);
    limit.set(
      open
        ? withSequence(
            withTiming(Math.min(limit.get(), seen), { duration: 0 }),
            withTiming(CLOSED_HEIGHT, timing),
          )
        : withSequence(withTiming(seen, timing), withTiming(NO_LIMIT, { duration: 0 })),
    );
    setOpen(!open);
  };
  return (
    <View>
      <Animated.View style={limitStyle} className="overflow-hidden rounded-[12px] bg-subtle">
        <EdgeFadeScroll
          ref={box}
          className="grow-0"
          scrollEnabled={fromEnd}
          alwaysBounceVertical={false}
          onContentHeight={(next) => {
            setHeight(next);
            if (fromEnd) box.current?.scrollToEnd({ animated: false });
          }}
        >
          <View ref={content} className="px-3 py-2.5">
            {children}
          </View>
        </EdgeFadeScroll>
      </Animated.View>
      {clipped ? (
        <PressScale
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          className="-mb-1 self-start"
          contentClassName="min-h-9 justify-center px-1"
          hitSlop={6}
          onPress={toggle}
        >
          <Text className="font-t3-medium text-xs text-foreground-secondary">
            {open
              ? gt`Show less`
              : lineCount > 1
                ? gt`${plural(
                    { count: lineCount },
                    {
                      one: gtPart`Show all ${{ count: lineCount }} line`,
                      other: gtPart`Show all ${{ count: lineCount }} lines`,
                    },
                  )}`
                : gt`Show all`}
          </Text>
        </PressScale>
      ) : null}
    </View>
  );
}

function ApprovalEdits({ edits }: { readonly edits: ReadonlyArray<ApprovalEdit> }) {
  return edits.map((edit, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- edits never reorder and two may read alike
    <View key={index}>
      {(["removed", "added"] as const).map((side) =>
        edit[side] ? (
          <Text
            key={side}
            selectable
            className={cn(
              "font-mono text-sm leading-5",
              side === "removed" ? "text-diff-removed" : "text-diff-added",
            )}
          >
            {edit[side]
              .split("\n")
              .map((line) => `${side === "removed" ? "-" : "+"} ${line}`)
              .join("\n")}
          </Text>
        ) : null,
      )}
    </View>
  ));
}

function ApprovalTextParts(props: {
  readonly parts: ReadonlyArray<ApprovalTextPart>;
  readonly mono: boolean;
}) {
  return (
    <Text
      selectable
      className={cn(
        "text-sm",
        props.mono ? "font-mono leading-5 text-foreground" : "font-sans text-foreground-secondary",
      )}
    >
      {props.parts.map((part, index) =>
        part.named ? (
          // Tinted only: a second font inside wrapped lines makes Android lay the text out shorter
          // than it draws, which cuts off its last lines.
          // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
          <Text key={index} className="text-warning-foreground">
            {part.text}
          </Text>
        ) : (
          part.text
        ),
      )}
    </Text>
  );
}
