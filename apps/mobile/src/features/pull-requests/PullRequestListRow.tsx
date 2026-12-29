import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { changeRequestTermKind } from "../../lib/changeRequestTerm";
import { useGT, useMessages, select } from "gt-react-native";
import { memo } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { RowPressable } from "../../components/ui/RowPressable";
import { Menu } from "../../components/ui/Menu";
import type { MenuProps } from "../../components/ui/Menu.types";
import { cn } from "../../lib/cn";
import { RelativeTime } from "../../components/RelativeTime";
import {
  selectedThreadRowColors,
  THREAD_LIST_ROW_CONTAINER_STYLE,
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
  THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE,
} from "../threads/thread-list-row-appearance";
import { PullRequestAvatar, PullRequestDiffStats } from "./PullRequestPresentation";
import {
  pullRequestLabelColor,
  pullRequestListDiffStatsLabel,
  pullRequestListReviewStatus,
  pullRequestListRowsAreEqual,
  type EnvironmentPullRequestListEntry,
} from "./pullRequestList";
import {
  pullRequestChecksStatus,
  pullRequestConflict,
  pullRequestStatus,
} from "./pullRequestStatus";
import { PullRequestGlyph } from "./pullRequestGlyphs";

/** A label as list rows show it: its color as a dot beside quiet text, truncating. */
export function ListRowLabel(props: {
  readonly label: { readonly name: string; readonly color: string | null };
  readonly textClassName: string;
}) {
  const color = pullRequestLabelColor(props.label.color);
  return (
    <View className="min-w-0 shrink flex-row items-center gap-1.5" style={{ maxWidth: 160 }}>
      <View
        className="bg-icon-subtle"
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          ...(color ? { backgroundColor: color } : {}),
        }}
      />
      <Text className={cn("shrink text-xs", props.textClassName)} numberOfLines={1}>
        {props.label.name}
      </Text>
    </View>
  );
}

export const PullRequestListRow = memo(
  function PullRequestListRow(props: {
    readonly item: EnvironmentPullRequestListEntry;
    readonly onSelect: (item: EnvironmentPullRequestListEntry) => void;
    readonly selected: boolean;
    readonly sidebar: boolean;
    readonly busy: boolean;
    readonly getActions: (item: EnvironmentPullRequestListEntry) => MenuProps["actions"];
    readonly onAction: (item: EnvironmentPullRequestListEntry, action: string) => void;
  }) {
    const { item } = props;
    const foreground = props.selected
      ? selectedThreadRowColors.foregroundClassName
      : props.sidebar
        ? "text-drawer-foreground"
        : "text-foreground";
    const mutedForeground = props.selected
      ? selectedThreadRowColors.mutedForegroundClassName
      : props.sidebar
        ? "text-drawer-foreground-muted"
        : "text-foreground-muted";
    const tertiaryForeground = props.selected
      ? selectedThreadRowColors.mutedForegroundClassName
      : props.sidebar
        ? "text-drawer-foreground-muted"
        : "text-foreground-tertiary";
    const gt = useGT();
    const m = useMessages();
    const status = pullRequestStatus(item, m);
    const conflict = pullRequestConflict(item, m);
    const review = pullRequestListReviewStatus(item, m);
    const checksSpoken = item.checksState
      ? {
          passing: gt`checks passing`,
          failing: gt`checks failing`,
          pending: gt`checks pending`,
        }[item.checksState]
      : null;
    const checks = item.checksState ? pullRequestChecksStatus(item.checksState) : null;
    const hasSignals =
      item.labels.length > 0 ||
      conflict !== null ||
      checks !== null ||
      review !== null ||
      item.additions > 0 ||
      item.deletions > 0;
    return (
      <View
        style={
          props.sidebar ? THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE : THREAD_LIST_ROW_CONTAINER_STYLE
        }
      >
        <Menu
          shouldOpenOnLongPress
          title={`#${item.number} · ${item.repository}`}
          actions={props.getActions(item)}
          onPressAction={({ nativeEvent }) => props.onAction(item, nativeEvent.event)}
        >
          <RowPressable
            accessibilityRole="button"
            accessibilityState={{ selected: props.selected, busy: props.busy }}
            accessibilityLabel={[
              gt`${select(
                {
                  term: changeRequestTermKind(
                    sourceControlClients.get(item.provider).changeRequest,
                  ),
                },
                {
                  mr: "Merge request",
                  cr: "Change request",
                  other: "Pull request",
                },
              )} ${{ number: item.number }}`,
              item.title,
              status.label,
              item.visibility === "private" ? gt`Private` : null,
              conflict ? conflict.label.toLowerCase() : null,
              gt`by ${{ author: item.author?.login ?? gt`unknown author` }}`,
              review ? review.accessibleLabel : null,
              checksSpoken,
              item.stack
                ? gt`stack ${{ position: item.stack.position }} of ${{ size: item.stack.size }}`
                : null,
              item.labels.length ? item.labels.map((label) => label.name).join(", ") : null,
              pullRequestListDiffStatsLabel(item, m),
            ]
              .filter((part) => part !== null)
              .join(", ")}
            accessibilityHint={gt`Double tap to open. Touch and hold for quick actions.`}
            onPress={() => props.onSelect(item)}
            disabled={props.busy}
            interactionClassName={props.sidebar ? "bg-thread-hover" : "bg-row-hover"}
            style={props.sidebar ? THREAD_LIST_SIDEBAR_ROW_STYLE : undefined}
            className={cn(
              "gap-2 overflow-hidden",
              !props.sidebar && THREAD_LIST_ROW_CONTENT_CLASS_NAME,
              props.sidebar && "bg-drawer",
              props.selected && "bg-thread-selected",
              props.busy && "opacity-50",
            )}
          >
            {/* No flex-1: over a list it would lay this out as high as nothing while the row leaves. */}
            <View className="min-w-0 gap-1.5">
              <View className="flex-row items-start gap-3">
                <Text
                  className={cn("min-w-0 flex-1 text-base font-t3-medium", foreground)}
                  numberOfLines={2}
                  ellipsizeMode="tail"
                >
                  {item.title}
                </Text>
                {/* Open is what a list of pull requests is about, so only the other states say so. */}
                {item.state !== "open" || item.isDraft ? (
                  <View className="shrink-0 flex-row items-center gap-1 pt-0.5">
                    <SymbolView name={status.icon} size={14} tintColorClassName={status.tint} />
                    <Text className={cn("text-xs", status.text)}>{status.label}</Text>
                  </View>
                ) : null}
              </View>
              <View className="flex-row items-center gap-1.5">
                <PullRequestAvatar actor={item.author} size={16} />
                <Text className={cn("min-w-0 flex-1 text-xs", mutedForeground)} numberOfLines={1}>
                  {item.repository} <Text className={tertiaryForeground}>#{item.number}</Text>
                </Text>
                {item.visibility === "private" ? (
                  <SymbolView
                    name={PullRequestGlyph.private}
                    size={11}
                    tintColorClassName={
                      props.sidebar ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
                    }
                  />
                ) : null}
                {item.stack ? (
                  <View className="flex-row items-center gap-1">
                    <SymbolView
                      name={PullRequestGlyph.stack}
                      size={12}
                      tintColorClassName={
                        props.selected
                          ? selectedThreadRowColors.mutedIconTintClassName
                          : props.sidebar
                            ? "accent-drawer-foreground-muted"
                            : "accent-foreground-muted"
                      }
                    />
                    <Text className={cn("text-xs tabular-nums", mutedForeground)}>
                      {item.stack.position}/{item.stack.size}
                    </Text>
                  </View>
                ) : null}
                <Text className={cn("shrink-0 text-xs tabular-nums", tertiaryForeground)}>
                  <RelativeTime timestamp={item.updatedAt} />
                </Text>
              </View>
              {hasSignals ? (
                <View className="flex-row items-center gap-3">
                  <View className="min-w-0 flex-1 flex-row items-center gap-3">
                    {item.labels.slice(0, 2).map((label) => (
                      <ListRowLabel
                        key={label.name}
                        label={label}
                        textClassName={mutedForeground}
                      />
                    ))}
                    {item.labels.length > 2 ? (
                      <Text className={cn("shrink-0 text-xs", tertiaryForeground)}>
                        +{item.labels.length - 2}
                      </Text>
                    ) : null}
                  </View>
                  <View className="shrink-0 flex-row items-center gap-2">
                    {conflict ? (
                      <SymbolView
                        name={PullRequestGlyph.conflicting}
                        size={14}
                        tintColorClassName="accent-danger-foreground"
                      />
                    ) : null}
                    {checks ? (
                      <SymbolView
                        name={checks.icon}
                        size={14}
                        tintColorClassName={
                          item.checksState === "pending" ? "accent-icon-muted" : checks.tint
                        }
                      />
                    ) : null}
                    {review ? (
                      <SymbolView name={review.icon} size={14} tintColorClassName={review.tint} />
                    ) : null}
                    {item.additions || item.deletions ? (
                      <PullRequestDiffStats
                        additions={item.additions}
                        deletions={item.deletions}
                        compact
                      />
                    ) : null}
                  </View>
                </View>
              ) : null}
            </View>
          </RowPressable>
        </Menu>
      </View>
    );
  },
  (previous, next) =>
    pullRequestListRowsAreEqual(previous.item, next.item) &&
    previous.selected === next.selected &&
    previous.sidebar === next.sidebar &&
    previous.busy === next.busy &&
    previous.onSelect === next.onSelect &&
    previous.onAction === next.onAction &&
    previous.getActions === next.getActions,
);
