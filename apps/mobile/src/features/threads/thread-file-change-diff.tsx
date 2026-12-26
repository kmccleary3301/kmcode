import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { part, plural, T, useGT } from "gt-react-native";
import { useMemo, useState } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { EdgeFade } from "../../components/ui/EdgeFade";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { flattenThemeColor } from "../../lib/mobileTheme";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import {
  buildThreadFileChangeContent,
  distinctFileFolderLabels,
  fileBaseName,
  threadDiffBlocks,
  type ThreadDiffBlock,
} from "./thread-file-change-diff-model";

type FileChangeItem = Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>;

const PREVIEW_LINES = 16;
// A preview only a few lines short of the whole change would hide less than its own button takes.
const PREVIEW_SLACK_LINES = 4;
const MORE_LINES = 400;
const FADE_HEIGHT = 40;

/** A file edit as the change itself. Lines of one kind share a Text, so long edits stay cheap. */
export function ThreadFileChangeDiff(props: {
  readonly item: FileChangeItem;
  readonly accessibilityLabel?: string;
}) {
  const gt = useGT();
  const { transcriptStyle } = useAppearancePreferences();
  const minimal = Platform.OS === "android" && transcriptStyle === "minimal";
  const fadeHeight = minimal ? 20 : FADE_HEIGHT;
  const [limit, setLimit] = useState(PREVIEW_LINES);
  const content = useMemo(() => buildThreadFileChangeContent(props.item), [props.item]);
  const folders = useMemo(
    () =>
      content.kind === "diff"
        ? distinctFileFolderLabels(content.sections.map((section) => section.path))
        : [],
    [content],
  );
  const total =
    content.kind === "diff"
      ? content.sections.reduce((count, section) => count + section.lineCount, 0)
      : 0;
  const shown = total - limit <= PREVIEW_SLACK_LINES ? total : limit;
  const sections = useMemo(() => {
    if (content.kind !== "diff") return [];
    return content.sections.flatMap((section, index) => {
      const availableLines =
        shown -
        content.sections.reduce(
          (count, previous, previousIndex) =>
            previousIndex < index ? count + previous.lineCount : count,
          0,
        );
      if (availableLines <= 0) return [];
      const blocks = threadDiffBlocks(section.rows, availableLines);
      return [{ section, blocks, folder: folders[index] ?? "" }];
    });
  }, [content, folders, shown]);

  if (content.kind === "empty") {
    return (
      <Text className="text-sm text-foreground-muted">
        <T>This edit came without its changes.</T>
      </Text>
    );
  }
  if (content.kind === "output") {
    return (
      <Text selectable className="font-mono text-2xs leading-normal text-foreground-muted">
        {content.text}
      </Text>
    );
  }

  const hidden = total - shown;
  return (
    <View
      accessibilityLabel={props.accessibilityLabel}
      className={
        minimal
          ? "overflow-hidden rounded-lg border border-border-subtle bg-md-code-bg"
          : "overflow-hidden rounded-[14px] bg-subtle"
      }
    >
      {sections.map(({ section, blocks, folder }) => (
        <View key={section.path}>
          {content.sections.length > 1 ? (
            <View
              className={
                minimal
                  ? "min-h-[44px] flex-row flex-wrap items-center gap-1.5 px-3"
                  : "flex-row items-baseline gap-1.5 px-3 pb-1 pt-3"
              }
            >
              <Text numberOfLines={1} className="shrink font-t3-medium text-sm text-foreground">
                {fileBaseName(section.path)}
              </Text>
              {folder ? (
                <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
                  {folder}
                </Text>
              ) : null}
              <DiffCounts additions={section.additions} deletions={section.deletions} />
            </View>
          ) : null}
          <DiffBlocks blocks={blocks} minimal={minimal} />
        </View>
      ))}
      {hidden > 0 ? (
        <View>
          <View
            pointerEvents="none"
            className="absolute inset-x-0"
            style={{ top: -fadeHeight, height: fadeHeight }}
          >
            <BottomFade />
          </View>
          <RowPressable
            accessibilityRole="button"
            onPress={() => setLimit((current) => current + MORE_LINES)}
            className={
              minimal
                ? "min-h-[44px] items-center justify-center px-3"
                : "min-h-12 items-center justify-center px-3"
            }
          >
            <Text className="font-t3-medium text-sm text-foreground-secondary">
              {hidden <= MORE_LINES
                ? gt`${plural(
                    { count: hidden },
                    {
                      one: part`Show ${{ count: hidden }} more line`,
                      other: part`Show ${{ count: hidden }} more lines`,
                    },
                  )}`
                : gt`${plural(
                    { count: MORE_LINES },
                    {
                      one: part`Show ${{ count: MORE_LINES }} more line`,
                      other: part`Show ${{ count: MORE_LINES }} more lines`,
                    },
                  )}`}
            </Text>
          </RowPressable>
        </View>
      ) : null}
    </View>
  );
}

export function DiffCounts(props: {
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
}) {
  if (!props.additions && !props.deletions) return null;
  return (
    <View className="shrink-0 flex-row items-baseline gap-1.5">
      {props.additions ? (
        <Text className="text-xs tabular-nums text-diff-added">+{props.additions}</Text>
      ) : null}
      {props.deletions ? (
        <Text className="text-xs tabular-nums text-diff-removed">−{props.deletions}</Text>
      ) : null}
    </View>
  );
}

function DiffBlocks({
  blocks,
  minimal,
}: {
  readonly minimal: boolean;
  readonly blocks: ReadonlyArray<ThreadDiffBlock>;
}) {
  const { codeSurface } = useAppearanceCodeSurface();
  const lineHeight = minimal ? Math.round((codeSurface.fontSize * 19) / 12) : codeSurface.rowHeight;
  const code = {
    fontSize: minimal ? (codeSurface.fontSize * 13) / 12 : codeSurface.fontSize,
    lineHeight,
  };
  const gutter = {
    fontSize: minimal ? codeSurface.fontSize : codeSurface.lineNumberFontSize,
    lineHeight,
  };
  // Every block lines its code up on the widest line number in the edit.
  const digits = blocks.reduce(
    (width, block) => (block.kind === "lines" ? Math.max(width, block.numberWidth) : width),
    2,
  );
  return (
    <ScrollView
      horizontal
      nestedScrollEnabled
      directionalLockEnabled
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.scrollContent}
    >
      <View style={styles.blocks} className="py-2">
        {blocks.map((block) => {
          if (block.kind === "gap") {
            return (
              <Text key={block.id} style={gutter} className="px-3 text-foreground-muted">
                ⋯
              </Text>
            );
          }
          const added = block.change === "add";
          const removed = block.change === "delete";
          return (
            <View
              key={block.id}
              className={cn(
                "flex-row",
                added && "bg-diff-added-surface",
                removed && "bg-diff-removed-surface",
              )}
            >
              <Text
                accessible={false}
                importantForAccessibility="no"
                style={gutter}
                className={cn(
                  "pl-3 pr-2 font-mono",
                  added
                    ? "text-diff-added"
                    : removed
                      ? "text-diff-removed"
                      : "text-foreground-muted",
                )}
              >
                {block.numbers
                  .map(
                    (number) =>
                      `${number.padStart(digits, " ")} ${added ? "+" : removed ? "−" : " "}`,
                  )
                  .join("\n")}
              </Text>
              <Text
                selectable
                style={code}
                className={cn(
                  "pr-4 font-mono",
                  added || removed ? "text-foreground" : "text-foreground-secondary",
                )}
              >
                {block.text}
              </Text>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}

function BottomFade() {
  const { themeVariables: theme, transcriptStyle } = useAppearancePreferences();
  return (
    <EdgeFade
      edge="bottom"
      color={flattenThemeColor(
        theme[
          Platform.OS === "android" && transcriptStyle === "minimal"
            ? "--color-md-code-bg"
            : "--color-subtle"
        ],
        theme["--color-screen"],
      )}
      className="flex-1"
    />
  );
}

const styles = StyleSheet.create({
  scrollContent: { minWidth: "100%" },
  blocks: { flexGrow: 1 },
});
