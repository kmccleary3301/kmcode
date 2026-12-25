import { View } from "react-native";

import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText } from "./AppText";
import { Button } from "./Button";
import { SymbolView } from "./AppSymbol";
import { Menu } from "./Menu";
import { PressScale } from "./PressScale";
import type { SplitButtonProps } from "./SplitButton.types";

export function SplitButton(props: SplitButtonProps) {
  if (props.actions.length === 0) return <Button {...props} tone="primary" fullWidth />;
  const active = !props.disabled;
  const menuEnabled = props.actions.some((action) => !action.attributes?.disabled);
  return (
    <View
      className={`flex-row items-stretch overflow-hidden rounded-full ${active ? "bg-prominent-action" : "bg-subtle-strong"}`}
    >
      <PressScale
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        accessibilityState={{ disabled: Boolean(props.disabled), busy: Boolean(props.loading) }}
        disabled={props.disabled}
        onPress={props.onPress}
        className="min-w-0 flex-1 rounded-full"
        contentClassName="min-h-12 flex-row items-center justify-center gap-2 rounded-full px-4"
      >
        {props.icon ? (
          <SymbolView
            name={props.icon}
            size={16}
            tintColorClassName={active ? "accent-prominent-action-foreground" : "accent-icon-muted"}
          />
        ) : null}
        <View className="relative min-w-0 shrink items-center justify-center">
          <AppText
            className={`shrink text-center text-sm font-t3-medium ${props.loading ? "opacity-0" : active ? "text-prominent-action-foreground" : "text-foreground-muted"}`}
            numberOfLines={1}
            aria-hidden={Boolean(props.loading)}
          >
            {props.label}
          </AppText>
          {props.loading ? (
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="absolute inset-0 items-center justify-center"
            >
              <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
            </View>
          ) : null}
        </View>
      </PressScale>
      {props.actions.length > 0 ? (
        <View pointerEvents={menuEnabled ? "auto" : "none"}>
          <Menu
            title={props.menuTitle}
            actions={props.actions}
            onPressAction={({ nativeEvent }) => props.onPressAction(nativeEvent.event)}
          >
            <PressScale
              accessibilityRole="button"
              accessibilityLabel={props.menuTitle}
              accessibilityState={{ disabled: !menuEnabled }}
              disabled={!menuEnabled}
              // The height is set here: a percentage of this row's own height has nothing to resolve
              // against inside a list, and the button grew to fill the screen.
              contentClassName="min-h-12 w-12 items-center justify-center"
            >
              <SymbolView
                name="chevron.down"
                size={13}
                tintColorClassName={
                  active ? "accent-prominent-action-foreground" : "accent-icon-muted"
                }
              />
            </PressScale>
          </Menu>
        </View>
      ) : null}
    </View>
  );
}
