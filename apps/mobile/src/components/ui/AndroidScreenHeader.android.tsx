import { AppActivityIndicator } from "./AppActivityIndicator";
import { Column, Text as NativeText, RNHostView } from "@expo/ui/jetpack-compose";
import { useGT } from "gt-react-native";
import { use, useState, type ReactNode } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { BarArrivalContext } from "./BarArrivalContext";
import { EdgeFade } from "./EdgeFade";
import { BAR_IN } from "./Motion";
import { NativeAppBar } from "./NativeAppBar.android";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import { PressScale } from "./PressScale";
import { splitAndroidHeaderActions } from "./headerMenu.android";
import { useNativeTextStyle } from "../../features/settings/appearance/useScaledTextRole";
import { useToolbarLayout } from "./useToolbarLayout";
import { useControlTheme } from "./useControlTheme";
import { RoutedFormSheetContext } from "./RoutedFormSheetContext";

export interface AndroidHeaderAction {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly selected?: boolean;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly iconScale?: number;
  readonly overflowOnly?: boolean;
}

export function AndroidHeaderIconButton(props: {
  readonly minimal?: boolean | undefined;
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress?: () => void;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly iconScale?: number;
}) {
  return (
    <PressScale
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(props.disabled), selected: props.selected }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={
        props.minimal
          ? "size-[44px] items-center justify-center"
          : "size-12 items-center justify-center"
      }
    >
      <View
        className={
          props.minimal
            ? `size-[34px] items-center justify-center rounded-full ${props.selected ? "bg-subtle" : ""}`
            : `size-10 items-center justify-center rounded-full shadow-sm shadow-adaptive-black-a10-a20 ${
                props.disabled ? "bg-subtle-strong" : props.selected ? "bg-subtle" : "bg-raised"
              }`
        }
      >
        <SymbolView
          name={props.icon}
          size={Math.round(20 * (props.iconScale ?? 1))}
          tintColorClassName={props.disabled ? "accent-icon-subtle" : "accent-foreground-secondary"}
          type="monochrome"
        />
      </View>
    </PressScale>
  );
}

/** A soft edge lets scrolling content meet the header without a hard divider. */
export function AppBarEdgeFade() {
  const { colors } = useControlTheme();
  return (
    <EdgeFade
      edge="top"
      color={colors["--color-screen"]}
      style={{ position: "absolute", left: 0, right: 0, bottom: -12, height: 12, zIndex: 1 }}
    />
  );
}

export function AndroidScreenHeader(props: {
  readonly minimal?: boolean | undefined;
  readonly title: string;
  readonly titleContent?: ReactNode;
  readonly subtitle?: string | null;
  readonly subtitleAccent?: boolean;
  readonly actions?: ReadonlyArray<AndroidHeaderAction>;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly onBack?: () => void;
  readonly embedded?: boolean;
  readonly hideBottomBorder?: boolean;
}) {
  const gt = useGT();
  const { colors } = useControlTheme();
  const titleTypography = useNativeTextStyle("title", "bold");
  const subtitleTypography = useNativeTextStyle("label");
  const inFormSheet = use(RoutedFormSheetContext);
  const entering = use(BarArrivalContext) ? BAR_IN : undefined;
  const { paddingTop, paddingBottom } = useToolbarLayout(props.embedded || inFormSheet);
  const [headerWidth, setHeaderWidth] = useState(0);
  const { visibleActions, overflowActions } = splitAndroidHeaderActions(
    props.actions ?? [],
    headerWidth >= 600,
  );

  const navigationIcon =
    props.onBack || props.leading ? (
      <View collapsable={false} className="flex-row items-center">
        {props.onBack ? (
          <AndroidHeaderIconButton
            minimal={props.minimal}
            accessibilityLabel={gt`Navigate up`}
            icon="arrow.left"
            onPress={props.onBack}
          />
        ) : null}

        {props.leading}
      </View>
    ) : undefined;
  const actions =
    visibleActions.length > 0 || overflowActions.length > 0 || props.trailing ? (
      <Animated.View collapsable={false} entering={entering} className="flex-row items-center">
        {visibleActions.map((action) =>
          action.loading ? (
            <View
              key={action.accessibilityLabel}
              accessibilityLabel={action.accessibilityLabel}
              className="size-12 items-center justify-center"
            >
              <AppActivityIndicator colorClassName="accent-header-foreground" />
            </View>
          ) : (
            <AndroidHeaderIconButton
              minimal={props.minimal}
              key={action.accessibilityLabel}
              accessibilityLabel={action.accessibilityLabel}
              disabled={action.disabled}
              selected={action.selected}
              icon={action.icon}
              iconScale={action.iconScale}
              onPress={action.onPress}
            />
          ),
        )}
        {overflowActions.length > 0 ? (
          <AndroidAnchoredMenu
            actions={overflowActions.map((action, index) => ({
              id: String(index),
              title: action.accessibilityLabel,
              subtitle: action.subtitle,
              state: action.selected ? "on" : undefined,
              attributes: {
                disabled: Boolean(action.disabled),
                destructive: action.destructive,
              },
            }))}
            onPressAction={({ nativeEvent }) =>
              overflowActions[Number(nativeEvent.event)]?.onPress()
            }
          >
            {(open) => (
              <AndroidHeaderIconButton
                minimal={props.minimal}
                accessibilityLabel={gt`More actions`}
                icon="ellipsis"
                onPress={open}
              />
            )}
          </AndroidAnchoredMenu>
        ) : null}
        {props.trailing}
      </Animated.View>
    ) : undefined;
  const titleContent = props.titleContent ? (
    <Animated.View collapsable={false} entering={entering}>
      {props.titleContent}
    </Animated.View>
  ) : null;
  if (props.minimal)
    return (
      <View
        className="bg-screen"
        style={{ paddingTop }}
        onLayout={(event) => setHeaderWidth(event.nativeEvent.layout.width)}
      >
        {/* Two lines of title and the line below them fit, so every thread has the same bar. */}
        <View className="min-h-[60px] flex-row items-center px-[8px]">
          {navigationIcon}
          <View className="min-w-0 flex-1">{titleContent}</View>
          {actions}
        </View>
      </View>
    );
  return (
    <View
      onLayout={(event) => setHeaderWidth(event.nativeEvent.layout.width)}
      className={
        props.hideBottomBorder === false
          ? "border-b-hairline border-border-subtle bg-screen"
          : "bg-screen"
      }
      style={{
        paddingTop,
        paddingBottom,
        // Round buttons draw inside their touch targets; this puts their edges on the page's margin.
        paddingLeft: props.onBack ? 4 : 0,
        paddingRight: props.onBack ? 4 : 8,
        borderBottomWidth: props.hideBottomBorder === false ? undefined : 0,
      }}
    >
      {inFormSheet ? (
        <View
          pointerEvents="none"
          className="absolute top-1 h-1 w-8 self-center rounded-full bg-foreground-muted/40"
        />
      ) : null}
      <NativeAppBar
        navigationIcon={navigationIcon}
        title={
          titleContent ? (
            <RNHostView matchContents={{ vertical: true }}>{titleContent}</RNHostView>
          ) : !props.subtitle ? (
            <NativeText
              color={colors["--color-foreground"]}
              maxLines={1}
              overflow="ellipsis"
              style={titleTypography}
            >
              {props.title}
            </NativeText>
          ) : (
            <Column>
              <NativeText
                color={colors["--color-foreground"]}
                maxLines={1}
                overflow="ellipsis"
                style={titleTypography}
              >
                {props.title}
              </NativeText>
              {props.subtitle ? (
                <NativeText
                  color={colors["--color-foreground-muted"]}
                  maxLines={1}
                  overflow="ellipsis"
                  style={subtitleTypography}
                >
                  {props.subtitle}
                </NativeText>
              ) : null}
            </Column>
          )
        }
        actions={actions}
      />
      <AppBarEdgeFade />
    </View>
  );
}
