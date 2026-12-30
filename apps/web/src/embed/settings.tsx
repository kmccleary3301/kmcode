import {
  createMemoryHistory,
  RouterProvider,
  useRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import {
  revealSettingsSearchTarget,
  searchSettings,
  SETTINGS_NAV_LABELS,
  settingsNavGroups,
} from "../components/settings/settingsSearch";
import {
  useAvailableSettingsSearchItems,
  useHasMcpGatewayEnvironment,
  useHasSecretProvidersEnvironment,
} from "../components/settings/useAvailableSettingsSearchItems";
import { type AppRouter, getRouter } from "../router";
import type { EmbedHost } from "./host";

export interface EmbedSettingsLink {
  readonly path: string;
  readonly label: string;
}

/** What a page lists beside the settings, in the order the app lists it. */
export interface EmbedSettingsIndex {
  readonly groups: ReadonlyArray<{
    readonly heading: string;
    readonly pages: readonly EmbedSettingsLink[];
  }>;
  /** Settings that match, best first; `path` opens the page at that setting. */
  readonly search: (query: string) => ReadonlyArray<EmbedSettingsLink & { readonly page: string }>;
}

/** Settings the page has instead: see AppearanceSettingsPanel. */
const PAGE_THEME_SETTINGS = new Set<string>(["color-scheme", "theme"]);

const isSettingsPath = (path: string): boolean => /^\/settings(?:[/?#]|$)/.test(path);

/**
 * A page shows the settings beside a thread, so they have a place of their own to be: a second
 * router. A step from one to the other, such as a task's link to its thread, crosses over here. It
 * leaves neither page, so neither has unsaved work to ask about.
 */
function steer(
  history: RouterHistory,
  stays: (path: string) => boolean,
  elsewhere: (path: string, state: unknown) => void,
  router: () => AppRouter | undefined,
): RouterHistory {
  const { push, replace } = history;
  const cross = (path: string, state: unknown) => {
    elsewhere(path, state);
    // The router waits for its own history to move, which it does not here.
    queueMicrotask(() => router()?.commitLocationPromise?.resolve());
  };
  history.push = (path, state, options) =>
    stays(path) ? push(path, state, options) : cross(path, state);
  history.replace = (path, state, options) =>
    stays(path) ? replace(path, state, options) : cross(path, state);
  return history;
}

let settingsRouter: AppRouter | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export interface EmbedNavigation {
  /** A setting the app sent the user to: the page brings its settings forward. */
  readonly onOpenSettings: (path: string) => void;
  /** The other way: something in the settings lives in the main view. */
  readonly onOpenMain: () => void;
  readonly onSettingsPathChange: (path: string) => void;
}

/** The main view's history, whose steps to a setting go to the settings instead. */
export function mainHistory(path: string, navigation: EmbedNavigation): RouterHistory {
  return steer(
    createMemoryHistory({ initialEntries: [isSettingsPath(path) ? "/" : path] }),
    (next) => !isSettingsPath(next),
    (next, state) => {
      showSettings(next, navigation, state);
      navigation.onOpenSettings(next.replace(/[?#].*$/, ""));
    },
    () => mainRouter,
  );
}

let mainRouter: AppRouter | undefined;
let reportIndex: (index: EmbedSettingsIndex) => void = () => {};

export function connectSettings(
  router: AppRouter,
  onIndex: (index: EmbedSettingsIndex) => void,
): void {
  mainRouter = router;
  reportIndex = onIndex;
}

export function showSettings(path: string, navigation: EmbedNavigation, state?: unknown): void {
  const target = path.split("#")[1];
  if (target) revealSettingsSearchTarget(target);
  // The app's own search marks the setting it opens the same way.
  const entryState = state ?? (target ? { settingsTargetHighlight: true } : {});
  if (settingsRouter !== undefined) {
    settingsRouter.history.replace(path, entryState);
    return;
  }
  const history = steer(
    createMemoryHistory({ initialEntries: ["/settings/general"] }),
    isSettingsPath,
    (next) => {
      mainRouter?.history.push(next);
      navigation.onOpenMain();
    },
    () => settingsRouter,
  );
  history.replace(path, entryState);
  const router = getRouter(history);
  router.subscribe("onResolved", () =>
    navigation.onSettingsPathChange(router.state.location.pathname),
  );
  settingsRouter = router;
  for (const listener of listeners) listener();
}

export function useIsSettingsRouter(): boolean {
  return useRouter() === settingsRouter;
}

/** Stands in for the modal around the settings, whose frame and close button the page has. */
export function EmbeddedSettingsFrame({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  // As in AppRouteModal: a field that saves on blur saves before its page goes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- router listener that blurs a field before navigation unmounts it
  useEffect(
    () =>
      router.subscribe("onBeforeLoad", ({ pathChanged }) => {
        const focused = document.activeElement;
        if (
          pathChanged &&
          focused instanceof HTMLElement &&
          focused.matches("input, textarea, [contenteditable]") &&
          ref.current?.contains(focused)
        ) {
          focused.blur();
        }
      }),
    [router],
  );
  return (
    <div
      ref={ref}
      className="relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground outline-none"
      aria-label={label}
      data-t3-app=""
      role="region"
      tabIndex={-1}
    >
      {children}
      <GlobalVoiceInputIndicator />
    </div>
  );
}

/** Draws the settings where the page wants them, and tells it what there is to list. */
export function EmbeddedSettings({ host }: { readonly host: EmbedHost }) {
  const m = useMessages();
  const router = useSyncExternalStore(subscribe, () => settingsRouter);
  const available = useAvailableSettingsSearchItems();
  const groups = settingsNavGroups(
    useHasSecretProvidersEnvironment(),
    useHasMcpGatewayEnvironment(),
  );
  const items = available.filter((item) => !PAGE_THEME_SETTINGS.has(item.id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the list to the page around the app
  useEffect(() => {
    reportIndex({
      groups: groups.map(({ heading, paths }) => ({
        heading: m(heading),
        pages: paths.map((path) => ({ path, label: m(SETTINGS_NAV_LABELS[path]) })),
      })),
      search: (query) =>
        searchSettings(query, items, m).map((item) => ({
          path: `${item.to}#${item.targetId ?? item.id}`,
          label: m(item.title),
          page: m(SETTINGS_NAV_LABELS[item.to]),
        })),
    });
  }, [groups, items, m]);
  return router === undefined
    ? null
    : createPortal(<RouterProvider router={router} />, host.settings);
}
