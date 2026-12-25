import * as Haptics from "expo-haptics";
import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { cn } from "../../lib/cn";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { AppText as Text } from "./AppText";
import { NavigationRow } from "./NavigationRow";
import { RowPressable } from "./RowPressable";

// Rows measured to a fraction of a pixel leave a line of the page showing between them.
const ANDROID_OVERLAP = { marginTop: -StyleSheet.hairlineWidth };
const GROUP_RADIUS =
  Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios;

/** A picker row in a grouped list; the first and last rows round the group's corners. */
export function SelectionRow(props: {
  readonly icon?: AppSymbolName;
  /** Drawn where the icon goes, for marks a symbol can't express (a label's color dot). */
  readonly leading?: ReactNode;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly selected: boolean;
  /** "checkbox" when several rows can be selected at once. */
  readonly role?: "radio" | "checkbox";
  readonly isFirst?: boolean;
  readonly isLast?: boolean;
  readonly subtitle?: string;
  readonly title: string;
}) {
  const role = props.role ?? "radio";
  const overlap = Platform.OS === "android" && !props.isFirst ? ANDROID_OVERLAP : undefined;
  const row =
    Platform.OS === "android" ? (
      <NavigationRow
        className="bg-grouped-card"
        {...(props.isLast ? {} : { style: overlap })}
        title={props.title}
        subtitle={props.subtitle}
        leading={
          props.icon ? (
            <SymbolView name={props.icon} size={24} tintColorClassName="accent-icon-muted" />
          ) : (
            props.leading
          )
        }
        trailing={
          props.selected ? (
            <SymbolView name="checkmark" size={20} tintColorClassName="accent-focus" />
          ) : null
        }
        accessibilityRole={role}
        accessibilityState={{ checked: props.selected }}
        disabled={props.disabled}
        onPress={() => {
          if (!props.disabled) void Haptics.selectionAsync().catch(() => undefined);
          props.onPress();
        }}
      />
    ) : (
      <RowPressable
        accessibilityLabel={[props.title, props.subtitle].filter(Boolean).join(", ")}
        accessibilityRole={role}
        accessibilityState={{ checked: props.selected }}
        className={cn(
          "min-h-14 flex-row items-center gap-3 bg-grouped-card px-4 py-3",
          !props.isLast && "border-b-hairline border-border-subtle",
        )}
        disabled={props.disabled}
        onPress={() => {
          if (!props.disabled) void Haptics.selectionAsync().catch(() => undefined);
          props.onPress();
        }}
        style={{ opacity: props.disabled ? 0.45 : 1 }}
      >
        {props.icon ? (
          <SymbolView
            name={props.icon}
            size={17}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        ) : (
          (props.leading ?? null)
        )}
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base font-t3-medium text-foreground" numberOfLines={1}>
            {props.title}
          </Text>
          {props.subtitle ? (
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {props.subtitle}
            </Text>
          ) : null}
        </View>
        {props.selected ? (
          <SymbolView
            name="checkmark"
            size={16}
            tintColorClassName="accent-icon"
            type="monochrome"
            weight="semibold"
          />
        ) : null}
      </RowPressable>
    );
  if (!props.isFirst && !props.isLast) return row;
  return (
    <View
      className="overflow-hidden"
      style={[
        overlap,
        props.isFirst && {
          borderTopLeftRadius: GROUP_RADIUS,
          borderTopRightRadius: GROUP_RADIUS,
        },
        props.isLast && {
          borderBottomLeftRadius: GROUP_RADIUS,
          borderBottomRightRadius: GROUP_RADIUS,
        },
      ]}
    >
      {row}
    </View>
  );
}
