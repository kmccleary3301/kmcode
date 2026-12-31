import * as Haptics from "expo-haptics";
import type { ReactNode } from "react";
import { Platform, View } from "react-native";
import { SymbolView } from "./AppSymbol";
import { ListRowLayout, RowSeparator } from "./ListRowLayout";
import { RadioIndicator } from "./RadioIndicator";
import { RowPressable } from "./RowPressable";

export function ListChoiceRow(props: {
  readonly label: string;
  readonly leading?: ReactNode;
  readonly description?: string;
  readonly meta?: ReactNode;
  readonly selected: boolean;
  /** Several rows can be selected at once. */
  readonly multiple?: boolean;
  readonly separated?: boolean;
  readonly disabled?: boolean;
  /** Drawn as disabled while it can still be pressed. */
  readonly dimmed?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <RowPressable
      accessibilityRole={props.multiple ? "checkbox" : "radio"}
      accessibilityLabel={props.label}
      accessibilityHint={props.description}
      accessibilityState={{ checked: props.selected, disabled: Boolean(props.disabled) }}
      disabled={props.disabled}
      onPress={() => {
        if (!props.disabled) void Haptics.selectionAsync().catch(() => undefined);
        props.onPress();
      }}

      // Like UIKit and Material lists, only the checkmark or radio marks the selected row.
      className="bg-transparent"
    >
      {props.separated ? <RowSeparator /> : null}
      <ListRowLayout
        label={props.label}
        leading={props.leading}
        description={props.description}
        meta={props.meta}
        disabled={props.disabled || props.dimmed}
        accessory={
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            className="size-6 items-center justify-center"
          >
            {Platform.OS === "android" && !props.multiple ? (
              <RadioIndicator selected={props.selected} />
            ) : props.selected ? (
              <SymbolView
                name="checkmark"
                size={18}
                tintColorClassName="accent-primary-text"
                type="monochrome"
                weight="semibold"
              />
            ) : null}
          </View>
        }
      />
    </RowPressable>
  );
}
