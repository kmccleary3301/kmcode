import type { EnvironmentIssueEntry } from "@t3tools/client-runtime/issue-list";
import { issueDisplayKey } from "@t3tools/client-runtime/issue-presentation";
import { useGT, plural, part } from "gt-react-native";
import { memo } from "react";
import { View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { ListRowLabel } from "../pull-requests/PullRequestListRow";
import { PullRequestAvatar } from "../pull-requests/PullRequestPresentation";
import {
  selectedThreadRowColors,
  THREAD_LIST_ROW_CONTAINER_STYLE,
  THREAD_LIST_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
} from "../threads/thread-list-row-appearance";
import { issueStatus } from "./issuePresentation";

export const IssueListRow = memo(function IssueListRow(props: {
  readonly item: EnvironmentIssueEntry;
  readonly onSelect: (item: EnvironmentIssueEntry) => void;
  readonly selected: boolean;
  readonly sidebar: boolean;
}) {
  const gt = useGT();
  const { item } = props;
  const foreground = props.selected
    ? selectedThreadRowColors.foregroundClassName
    : props.sidebar
      ? "text-drawer-foreground"
      : "text-foreground";
  const muted = props.selected
    ? selectedThreadRowColors.mutedForegroundClassName
    : props.sidebar
      ? "text-drawer-foreground-muted"
      : "text-foreground-muted";
  const status = issueStatus(item.state);
  return (
    <View
      style={
        props.sidebar ? THREAD_LIST_SIDEBAR_ROW_CONTAINER_STYLE : THREAD_LIST_ROW_CONTAINER_STYLE
      }
    >
      <RowPressable
        accessibilityRole="button"
        accessibilityState={{ selected: props.selected }}
        accessibilityLabel={[
          gt`Issue ${{ key: item.displayKey }}`,
          item.title,
          status.label,
          gt`by ${{ author: item.author?.login ?? gt`unknown author` }}`,
          item.labels.length ? item.labels.map((label) => label.name).join(", ") : null,
          item.commentCount
            ? gt`${plural(
                { count: item.commentCount },
                {
                  one: part`${{ count: item.commentCount }} comment`,
                  other: part`${{ count: item.commentCount }} comments`,
                },
              )}`
            : null,
        ]
          .filter(Boolean)
          .join(", ")}
        onPress={() => props.onSelect(item)}
        interactionClassName={props.sidebar ? "bg-thread-hover" : "bg-row-hover"}
        style={props.sidebar ? THREAD_LIST_SIDEBAR_ROW_STYLE : undefined}
        className={cn(
          "gap-2 overflow-hidden",
          !props.sidebar && THREAD_LIST_ROW_CONTENT_CLASS_NAME,
          props.sidebar && "bg-drawer",
          props.selected && "bg-thread-selected",
        )}
      >
        <View className="min-w-0 flex-1 gap-1.5">
          <View className="flex-row items-start gap-3">
            <Text
              className={cn("min-w-0 flex-1 text-base font-t3-medium", foreground)}
              numberOfLines={2}
              ellipsizeMode="tail"
            >
              {item.title}
            </Text>
            {/* Open is what a list of issues is about, so only the other states say so. */}
            {item.state.category !== "open" ? (
              <View className="shrink-0 flex-row items-center gap-1 pt-0.5">
                <SymbolView name={status.icon} size={14} tintColorClassName={status.tint} />
                <Text className={cn("text-xs", status.text)}>{status.label}</Text>
              </View>
            ) : null}
          </View>
          <View className="flex-row items-center gap-1.5">
            <PullRequestAvatar actor={item.author} size={16} />
            <Text className={cn("min-w-0 flex-1 text-xs", muted)} numberOfLines={1}>
              {issueDisplayKey(item)}
            </Text>
            {item.commentCount > 0 ? (
              <View className="shrink-0 flex-row items-center gap-1">
                <SymbolView name="bubble.left" size={12} tintColorClassName="accent-icon-muted" />
                <Text className={cn("text-xs tabular-nums", muted)}>{item.commentCount}</Text>
              </View>
            ) : null}
            <Text className={cn("shrink-0 text-xs tabular-nums", muted)}>
              <RelativeTime timestamp={item.updatedAt} />
            </Text>
          </View>
          {item.labels.length > 0 ? (
            <View className="flex-row items-center gap-3">
              <View className="min-w-0 flex-1 flex-row items-center gap-3">
                {item.labels.slice(0, 2).map((label) => (
                  <ListRowLabel key={label.name} label={label} textClassName={muted} />
                ))}
                {item.labels.length > 2 ? (
                  <Text className={cn("shrink-0 text-xs", muted)}>+{item.labels.length - 2}</Text>
                ) : null}
              </View>
            </View>
          ) : null}
        </View>
      </RowPressable>
    </View>
  );
});
