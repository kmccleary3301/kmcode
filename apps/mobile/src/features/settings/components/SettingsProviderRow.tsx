import type { ReactNode } from "react";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { RowSeparator } from "../../../components/ui/ListRowLayout";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { cn } from "../../../lib/cn";

/**
 * One integration in a settings list: its mark, what state it is in, an optional switch, and its
 * own page behind the row.
 */
export function SettingsProviderRow(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly description: string;
  readonly ready: boolean;
  readonly separated: boolean;
  /** Opens the rest: the integration's page, or what to do about its state. */
  readonly onPress: () => void;
  readonly toggle?: {
    readonly accessibilityLabel: string;
    readonly value: boolean;
    readonly disabled: boolean;
    readonly onValueChange: (value: boolean) => void;
  };
}) {
  const gt = useGT();
  const summary = (
    <View className="min-w-0 flex-1 flex-row items-center gap-3">
      <View className={cn("size-6 items-center justify-center", !props.ready && "opacity-60")}>
        {props.icon}
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text textRole="body" className="text-foreground" numberOfLines={1}>
          {props.label}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
          {props.description}
        </Text>
      </View>
    </View>
  );
  return (
    <View className="flex-row items-center gap-3 px-4 py-3.5">
      {props.separated ? <RowSeparator /> : null}
      <Pressable
        className="min-w-0 flex-1 active:opacity-70"
        accessibilityRole="button"
        accessibilityLabel={gt`Manage ${{ provider: props.label }}`}
        accessibilityHint={props.description}
        onPress={props.onPress}
      >
        {summary}
      </Pressable>
      {props.toggle ? (
        <ThemedSwitch
          accessibilityLabel={props.toggle.accessibilityLabel}
          style={{ alignSelf: "center" }}
          disabled={props.toggle.disabled}
          onValueChange={props.toggle.onValueChange}
          value={props.toggle.value}
        />
      ) : null}
      {!props.toggle ? (
        <Pressable
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onPress={props.onPress}
          style={{ minWidth: 24, minHeight: 44, alignItems: "center", justifyContent: "center" }}
        >
          <SymbolView
            name="chevron.right"
            size={16}
            tintColorClassName="accent-chevron"
            type="monochrome"
          />
        </Pressable>
      ) : null}
    </View>
  );
}
