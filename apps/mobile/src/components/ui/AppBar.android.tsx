import { useGT } from "gt-react-native";
import { type RefObject, use, useRef, useState } from "react";
import { Keyboard, type TextInputInstance, useWindowDimensions, View } from "react-native";
import { useHardwareBack } from "../../lib/backHandler";
import { useToolbarLayout } from "./useToolbarLayout";
import { BottomSheetContext } from "./BottomSheetContext";
import { RoutedFormSheetContext } from "./RoutedFormSheetContext";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useSidebarToggle } from "../../features/layout/useSidebarToggle";
import { useAdaptiveWorkspaceLayout } from "../../features/layout/adaptive-workspace-context";
import { InspectorCloseContext } from "../../features/layout/inspector-bar-store";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";
import {
  AndroidHeaderIconButton,
  AndroidScreenHeader,
  AppBarEdgeFade,
} from "./AndroidScreenHeader.android";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import { resolveScaledTextRole } from "../../lib/appearancePreferences";
import { cn } from "../../lib/cn";
import { SymbolView } from "./AppSymbol";
import { AppText } from "./AppText";
import { MotionSwap } from "./Motion";
import { ScreenHeaderButton } from "./ScreenHeaderButton.android";
import { Button } from "./Button";
import { SearchField } from "./SearchField";
import { findAppBarMenuItem, menuActionsFromAppBarItems } from "./menuActionItems";
import type { AppBarMenuItem, AppBarProps, AppBarSearch } from "./AppBar.types";
import { useHasWorkspaceAppBar, WorkspaceAppBar } from "./WorkspaceAppBar.android";

export const listSearchMode = "collapsible";

function selectMenuItem(items: ReadonlyArray<AppBarMenuItem>, id: string) {
  const action = findAppBarMenuItem(items, id);
  if (action && !action.disabled) action.onPress();
}

interface SearchState {
  readonly searching: boolean;
  readonly open: () => void;
  readonly close: () => void;
  readonly inputRef: RefObject<TextInputInstance | null>;
}

export function AppBar(barProps: AppBarProps) {
  const { layout } = useAdaptiveWorkspaceLayout();
  const props = {
    ...barProps,
    onBack:
      barProps.onBack ??
      (layout.usesSplitView ? barProps.backInSplitView?.onPress : barProps.onBackToList),
  };
  return props.search ? (
    <SearchableAppBar {...props} search={props.search} />
  ) : (
    <AppBarView {...props} />
  );
}

// Only a bar with search registers for hardware back: its focus check needs a navigation
// context, and sheet headers such as Arrange threads render outside one.
function SearchableAppBar(props: AppBarProps & { readonly search: AppBarSearch }) {
  const { search } = props;
  const [searchOpen, setSearchOpen] = useState(false);
  const localInputRef = useRef<TextInputInstance>(null);
  const inputRef = search.inputRef ?? localInputRef;
  const inline = search.mode === "inline";
  const controlled = search.active !== undefined;
  const searching =
    inline || (controlled ? search.active === true : searchOpen || search.value.length > 0);
  const open = () => {
    if (!controlled) setSearchOpen(true);
    search.onOpen?.();
    inputRef.current?.focus();
  };
  const close = () => {
    if (!controlled) {
      search.onChangeText("");
      setSearchOpen(false);
      Keyboard.dismiss();
    }
    search.onClose?.();
  };
  useHardwareBack(searching && !inline && !controlled, () => {
    close();
    return true;
  });
  return <AppBarView {...props} searchState={{ searching, open, close, inputRef }} />;
}

function AppBarView(props: AppBarProps & { readonly searchState?: SearchState }) {
  const gt = useGT();
  const { search, searchState } = props;
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const inFormSheet = use(RoutedFormSheetContext);
  const { height, paddingTop, paddingBottom } = useToolbarLayout(props.sheet || inFormSheet);
  const { appearance, themeVariables, transcriptStyle } = useAppearancePreferences();
  const inWorkspace = useHasWorkspaceAppBar();
  const sidebarToggle = useSidebarToggle();
  const closeInspector = use(InspectorCloseContext);
  // A bottom sheet owns the pull at its top, so refresh needs a button there.
  const inBottomSheet = use(BottomSheetContext);
  // Every sheet closes at the same corner. A docked inspector keeps its button at the far edge.
  const closeInspectorLeads = closeInspector !== null && inBottomSheet && !props.onBack;
  const inline = search?.mode === "inline";
  const searching = searchState?.searching === true;
  const actions = props.refresh
    ? [
        ...(props.actions ?? []),
        { ...props.refresh, icon: "arrow.clockwise" as const, overflowOnly: !inBottomSheet },
      ]
    : props.actions;
  const openSearch = () => searchState?.open();
  const closeSearch = () => searchState?.close();

  const searchLabel = search?.accessibilityLabel ?? search?.placeholder ?? "";
  const searchField =
    search && searchState ? (
      <SearchField
        inputRef={searchState.inputRef}
        accessibilityLabel={searchLabel}
        clearAccessibilityLabel={search.clearAccessibilityLabel ?? gt`Clear search`}
        placeholder={
          search.compactToolbar
            ? (search.compactPlaceholder ?? search.placeholder)
            : search.placeholder
        }
        value={search.value}
        onChangeText={search.onChangeText}
        onSubmit={search.onSubmit}
        onClear={search.onClear}
        autoFocus={!inline}
      />
    ) : null;

  if (inWorkspace) {
    const menu = props.menus?.[0];
    const icon = typeof menu?.icon === "string" ? menu.icon : menu?.icon.android;
    return (
      <WorkspaceAppBar
        title={props.title}
        titleContent={props.titleContent}
        search={
          search
            ? {
                accessibilityLabel: searchLabel,
                active: searching,
                field: searchField,
                onOpen: openSearch,
                onClose: closeSearch,
              }
            : undefined
        }
        filter={
          menu
            ? {
                accessibilityLabel: menu.title,
                customized: icon?.endsWith(".fill") === true,
                actions: menuActionsFromAppBarItems(menu.items),
                onSelect: (id) => selectMenuItem(menu.items, id),
              }
            : undefined
        }
      />
    );
  }

  // What fits on one line between the bar's buttons and the chevron, at about half an em a letter.
  // The two sizes are a step apart, so moving from thread to thread does not change the look of the bar.
  const titleSize = resolveScaledTextRole("body", appearance.baseFontSize).fontSize;
  const titleFitsOneLine = props.title.length * titleSize * 0.55 <= windowWidth - 180;
  const titleMenu = props.titleMenu?.items;
  const minimal = titleMenu !== undefined && transcriptStyle === "minimal";
  // A new thread has no actions until the server knows it. Its title reads the same either way.
  const threadTitle = titleMenu ? (
    <>
      <View nativeID="session-page" className="flex-row items-center gap-1.5">
        {/* Outside minimal a long title takes a second line where the bar has room for it. Naming
            a thread must not move the page under the bar. */}
        <AppText
          numberOfLines={minimal || fontScale > 1.15 || titleFitsOneLine ? 1 : 2}
          style={minimal ? { letterSpacing: -0.08, includeFontPadding: false } : undefined}
          className={cn(
            "shrink font-t3-medium text-foreground",
            minimal ? "text-sm" : titleFitsOneLine ? "text-base" : "text-sm",
          )}
        >
          {props.title}
        </AppText>
        <View style={{ opacity: titleMenu.length > 0 ? 1 : 0 }}>
          <SymbolView
            name="chevron.down"
            size={minimal ? 13 : 12}
            tintColorClassName="accent-icon-muted"
          />
        </View>
      </View>
      {props.subtitle ? (
        <MotionSwap
          nativeID="session-page"
          value={props.subtitle}
          roll
          style={minimal ? { marginTop: 1 } : undefined}
        >
          {(subtitle) => (
            <View className="flex-row items-center gap-1">
              {props.subtitleMark ? (
                <SymbolView
                  name={props.subtitleMark}
                  size={13}
                  tintColorClassName="accent-foreground-muted"
                />
              ) : null}
              <AppText
                textRole="label"
                ellipsizeMode={minimal ? "middle" : "tail"}
                style={
                  minimal ? { fontSize: 13, lineHeight: 18, includeFontPadding: false } : undefined
                }
                numberOfLines={1}
                className={cn(
                  "shrink",
                  props.subtitleAccent ? "text-primary-text" : "text-foreground-muted",
                )}
              >
                {subtitle}
              </AppText>
            </View>
          )}
        </MotionSwap>
      ) : null}
    </>
  ) : null;
  const titleContent = titleMenu?.length ? (
    <AndroidAnchoredMenu
      // The popup retains its submenu until the available actions or their date change.
      key={titleMenu
        .flatMap((item) =>
          "items" in item ? [item.id, ...item.items.map((choice) => choice.id)] : item.id,
        )
        .join("/")}
      className={minimal ? "min-h-[44px] justify-center" : undefined}
      accessibilityLabel={[props.title, props.subtitle].filter(Boolean).join(", ")}
      actions={menuActionsFromAppBarItems(titleMenu)}
      onPressAction={({ nativeEvent }) => selectMenuItem(titleMenu, nativeEvent.event)}
    >
      {threadTitle}
    </AndroidAnchoredMenu>
  ) : (
    (threadTitle ?? props.titleContent)
  );
  const menuView = props.menus?.map((menu) => (
    <AndroidAnchoredMenu
      key={menu.title}
      actions={menuActionsFromAppBarItems(menu.items)}
      title={menu.status ?? menu.title}
      onPressAction={({ nativeEvent }) => selectMenuItem(menu.items, nativeEvent.event)}
    >
      {(open) =>
        minimal ? (
          <AndroidHeaderIconButton
            minimal
            accessibilityLabel={menu.title}
            icon={menu.icon}
            onPress={open}
          />
        ) : (
          <ScreenHeaderButton accessibilityLabel={menu.title} icon={menu.icon} onPress={open} />
        )
      }
    </AndroidAnchoredMenu>
  ));
  const confirmButton = props.confirm ? (
    <View className="self-center">
      <Button
        label={props.confirm.label}
        tone="text"
        loading={props.confirm.loading}
        disabled={props.confirm.disabled}
        onPress={props.confirm.onPress}
      />
    </View>
  ) : null;
  const options =
    props.embedded || props.sheet ? null : (
      <NativeStackScreenOptions
        options={{
          ...(props.matchSearchSurface
            ? { contentStyle: { backgroundColor: themeVariables["--color-screen"] } }
            : undefined),
          headerShown: false,
          title: props.title,
        }}
        optionsVersion={props.optionsVersion}
      />
    );
  const header = (
    <AndroidScreenHeader
      minimal={minimal}
      title={props.title}
      titleContent={titleContent}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBack={props.onClose ? undefined : props.onBack}
      leading={
        (props.onClose ? (
          <AndroidHeaderIconButton
            minimal={minimal}
            accessibilityLabel={props.closeAccessibilityLabel ?? gt`Close`}
            icon="xmark"
            onPress={props.onClose}
          />
        ) : closeInspectorLeads ? (
          <AndroidHeaderIconButton
            minimal={minimal}
            accessibilityLabel={gt`Close`}
            icon="xmark"
            onPress={closeInspector}
          />
        ) : undefined) ??
        props.leading ??
        // Only a real button: any leading content takes the bar's navigation slot.
        (sidebarToggle && !props.sheet ? (
          <AndroidHeaderIconButton
            minimal={minimal}
            accessibilityLabel={sidebarToggle.accessibilityLabel}
            icon={sidebarToggle.icon}
            onPress={sidebarToggle.onPress}
          />
        ) : undefined)
      }
      embedded={props.sheet}
      hideBottomBorder={props.hideBottomBorder}
      actions={
        search && !inline
          ? [
              {
                accessibilityLabel: searchLabel,
                icon: "magnifyingglass",
                onPress: openSearch,
              },
              ...(actions ?? []),
            ]
          : actions
      }
      trailing={
        menuView?.length ||
        props.trailing ||
        props.confirm ||
        (closeInspector && !closeInspectorLeads) ? (
          <>
            {menuView}
            {props.trailing}
            {confirmButton}
            {closeInspector && !closeInspectorLeads ? (
              <AndroidHeaderIconButton
                minimal={minimal}
                accessibilityLabel={gt`Close inspector`}
                icon="xmark"
                onPress={closeInspector}
              />
            ) : null}
          </>
        ) : undefined
      }
    />
  );
  if (!search) {
    return (
      <>
        {options}
        {header}
      </>
    );
  }
  const hasLeadingSearchControl = Boolean(!inline || props.onClose || props.onBack);
  const hasTrailingSearchControl = Boolean(
    (inBottomSheet && props.refresh) || menuView?.length || (inline && confirmButton),
  );
  return (
    <>
      {options}
      {searching ? (
        <View
          className={
            props.hideBottomBorder === false
              ? "border-b-hairline border-border-subtle bg-screen"
              : "bg-screen"
          }
          // Match Material TopAppBar's 4dp icon inset on sides with an action button; pad bare field sides to 16dp.
          style={{
            paddingTop,
            paddingBottom,
            paddingStart: hasLeadingSearchControl ? 4 : 16,
            paddingEnd: hasTrailingSearchControl ? 4 : 16,
            borderBottomWidth: props.hideBottomBorder === false ? undefined : 0,
          }}
        >
          <View className="flex-row items-center gap-1" style={{ height }}>
            {inline ? (
              props.onClose ? (
                <ScreenHeaderButton
                  accessibilityLabel={props.closeAccessibilityLabel ?? gt`Close`}
                  icon="xmark"
                  onPress={props.onClose}
                />
              ) : props.onBack ? (
                <ScreenHeaderButton
                  accessibilityLabel={gt`Navigate up`}
                  icon="arrow.left"
                  onPress={props.onBack}
                />
              ) : null
            ) : (
              <ScreenHeaderButton
                accessibilityLabel={search.closeAccessibilityLabel ?? gt`Close search`}
                icon="arrow.left"
                onPress={closeSearch}
              />
            )}
            {searchField}
            {inBottomSheet && props.refresh ? (
              <ScreenHeaderButton
                accessibilityLabel={props.refresh.accessibilityLabel}
                disabled={props.refresh.disabled}
                icon="arrow.clockwise"
                onPress={props.refresh.onPress}
              />
            ) : null}
            {menuView}
            {inline ? confirmButton : null}
          </View>
          <AppBarEdgeFade />
        </View>
      ) : (
        header
      )}
    </>
  );
}
