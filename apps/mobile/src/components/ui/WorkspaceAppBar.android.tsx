import { useGT } from "gt-react-native";
import { Box, RNHostView } from "@expo/ui/jetpack-compose";
import { size } from "@expo/ui/jetpack-compose/modifiers";
import type { MenuAction } from "@react-native-menu/menu";
import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import { AndroidHeaderIconButton, AppBarEdgeFade } from "./AndroidScreenHeader.android";
import { AppText } from "./AppText";
import { NativeAppBar } from "./NativeAppBar.android";
import { FADE_IN, FADE_OUT, MotionStage, PageTitle } from "./Motion";
import { useToolbarLayout } from "./useToolbarLayout";

// Material TopAppBar: 48dp icon buttons, the last one 4dp from the end.
const ACTION_SIZE = 48;
const ACTION_START_INSET = 4;
// A 48dp button holds a 40dp circle, so this puts the circle on the 16dp margin of the rows below.
const ACTION_END_INSET = 12;

export interface WorkspaceAppBarProps {
  readonly title: string;
  readonly titleContent?: ReactNode;
  readonly search?: {
    readonly accessibilityLabel: string;
    readonly active: boolean;
    readonly field: ReactNode;
    readonly onOpen: () => void;
    readonly onClose: () => void;
  };
  /** Stays trailing while searching, so it never moves and still narrows the results. */
  readonly filter?: {
    readonly accessibilityLabel: string;
    readonly customized: boolean;
    readonly actions: MenuAction[];
    readonly onSelect: (id: string) => void;
  };
}

/** The page the bar is showing, and what every page it has shown last put in it. */
interface WorkspaceAppBarContent {
  readonly page: string | null;
  readonly pages: ReadonlyMap<string, WorkspaceAppBarProps>;
}

function createWorkspaceAppBarStore() {
  let content: WorkspaceAppBarContent = { page: null, pages: new Map() };
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => content,
    set: (page: string, next: WorkspaceAppBarProps) => {
      content = { page, pages: new Map(content.pages).set(page, next) };
      emit();
    },
    hide: (page: string) => {
      if (content.page !== page) return;
      content = { page: null, pages: content.pages };
      emit();
    },
    remove: (page: string) => {
      const pages = new Map(content.pages);
      if (!pages.delete(page)) return;
      content = { page: content.page === page ? null : content.page, pages };
      emit();
    },
  };
}

const WorkspaceAppBarStoreContext = createContext<ReturnType<
  typeof createWorkspaceAppBarStore
> | null>(null);

/**
 * Hosts one app bar above a set of workspace tab panes, so a tab switch swaps the bar's contents
 * instead of mounting a Compose bar per pane. The shown tab projects its contents into it.
 */
export function WorkspaceAppBarScope(props: {
  readonly children: ReactNode;
  /** Off, panes draw their own bars; the children keep their place so toggling keeps their state. */
  readonly enabled?: boolean;
  /** Settings lies over the tabs with a bar of its own, so the title here makes way for it. */
  readonly covered?: boolean;
}) {
  const [store] = useState(createWorkspaceAppBarStore);
  const enabled = props.enabled ?? true;
  return (
    <WorkspaceAppBarStoreContext value={enabled ? store : null}>
      {enabled ? <WorkspaceAppBarHost covered={props.covered === true} /> : null}
      {props.children}
    </WorkspaceAppBarStoreContext>
  );
}

function WorkspaceAppBarHost(props: { readonly covered: boolean }) {
  const store = use(WorkspaceAppBarStoreContext)!;
  const content = useSyncExternalStore(store.subscribe, store.get, store.get);
  return <WorkspaceAppBarView {...content} covered={props.covered} />;
}

export function useHasWorkspaceAppBar() {
  return use(WorkspaceAppBarStoreContext) !== null;
}

/** Shows a tab's header in the enclosing scope's bar, or inline outside one. */
export function WorkspaceAppBar(props: WorkspaceAppBarProps) {
  const store = use(WorkspaceAppBarStoreContext);
  const page = useId();
  // A retained tab stays mounted while hidden and still re-renders, so only the shown tab writes.
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- projects this tab's header into the out-of-tree workspace bar after every commit
  useLayoutEffect(() => {
    if (tabActive) store?.set(page, props);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the workspace bar when this tab hides
  useLayoutEffect(
    () => (store && tabActive ? () => store.hide(page) : undefined),
    [store, page, tabActive],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes this tab's title out of the workspace bar when it unmounts
  useLayoutEffect(() => (store ? () => store.remove(page) : undefined), [store, page]);
  return store ? null : <WorkspaceAppBarView page={page} pages={new Map([[page, props]])} />;
}

/** Every page keeps its title here, so a switch fades from one to the other along with the pages. */
function PageTitles(props: WorkspaceAppBarContent & { readonly covered: boolean }) {
  const [first, setFirst] = useState(props.page);
  if (first === null && props.page !== null) setFirst(props.page);
  return (
    <View collapsable={false} style={{ height: ACTION_SIZE }}>
      {Array.from(props.pages, ([page, { title, titleContent }]) => (
        <PageTitle
          key={page}
          active={page === props.page && !props.covered}
          initial={page === (first ?? props.page)}
        >
          {titleContent ?? (
            <AppText textRole="title" numberOfLines={1} className="font-t3-bold text-foreground">
              {title}
            </AppText>
          )}
        </PageTitle>
      ))}
    </View>
  );
}

/**
 * Every tab draws the same bar, so a switch only changes its contents. The actions sit over the bar
 * and the title host keeps one height: React Native content hosted in Compose lags Compose's layout
 * by a frame whenever its size changes, which showed as the filter jumping between tabs.
 */
function WorkspaceAppBarView(props: WorkspaceAppBarContent & { readonly covered?: boolean }) {
  const gt = useGT();
  const { search, filter } = (props.page === null ? undefined : props.pages.get(props.page)) ?? {};
  const searching = search?.active === true;
  const { height, paddingTop, paddingBottom } = useToolbarLayout();
  const filterMenu = filter ? (
    <AndroidAnchoredMenu
      actions={filter.actions}
      onPressAction={({ nativeEvent }) => filter.onSelect(nativeEvent.event)}
    >
      {(open) => (
        <AndroidHeaderIconButton
          accessibilityLabel={filter.accessibilityLabel}
          icon={
            filter.customized
              ? "line.3.horizontal.decrease.circle.fill"
              : "line.3.horizontal.decrease.circle"
          }
          onPress={open}
        />
      )}
    </AndroidAnchoredMenu>
  ) : null;
  return (
    <MotionStage phase={searching} className="bg-screen" style={{ paddingTop, paddingBottom }}>
      {searching ? (
        <View
          className="flex-row items-center gap-1"
          style={{
            height,
            paddingStart: ACTION_START_INSET,
            paddingEnd: filterMenu ? ACTION_END_INSET : 16,
          }}
        >
          <AndroidHeaderIconButton
            accessibilityLabel={gt`Close search`}
            icon="arrow.left"
            onPress={search.onClose}
          />
          {search.field}
          {filterMenu}
        </View>
      ) : (
        <View>
          <NativeAppBar
            title={
              <RNHostView matchContents={{ vertical: true }}>
                <PageTitles
                  page={props.page}
                  pages={props.pages}
                  covered={props.covered === true}
                />
              </RNHostView>
            }
            nativeActions={
              <Box modifiers={[size(ACTION_SIZE * 2 + ACTION_END_INSET, ACTION_SIZE)]} />
            }
          />
          <View
            pointerEvents="box-none"
            className="absolute flex-row items-center"
            style={{ right: ACTION_END_INSET, height }}
          >
            {search ? (
              <Animated.View entering={FADE_IN} exiting={FADE_OUT}>
                <AndroidHeaderIconButton
                  accessibilityLabel={search.accessibilityLabel}
                  icon="magnifyingglass"
                  onPress={search.onOpen}
                />
              </Animated.View>
            ) : null}
            {filterMenu}
          </View>
        </View>
      )}
      <AppBarEdgeFade />
    </MotionStage>
  );
}
