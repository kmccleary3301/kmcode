import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../index.css";
import "./page.css";

import { startAppServices } from "../appInit";
import { AppRoot } from "../AppRoot";
import { connectionAtomRuntime } from "../connection/runtime";
import { whenLocaleReady } from "../i18n/runtime";
import { trackKeyboardLayout } from "../keyboardLayout";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { EmbedHost } from "./host";
import { type EmbedPage, offerPage } from "./page";
import {
  connectSettings,
  type EmbedNavigation,
  type EmbedSettingsIndex,
  mainHistory,
  showSettings,
} from "./settings";
import { applyEmbedTheme, type EmbedTheme } from "./theme";

export interface EmbedOptions {
  readonly sidebar: HTMLElement;
  readonly main: HTMLElement;
  readonly settings: HTMLElement;
  readonly theme: EmbedTheme;
  /** Where the app opens, such as `/environment/thread`. */
  readonly path?: string | undefined;
  readonly onPathChange?: ((path: string) => void) | undefined;
  /** The page's own address for a path, so a link opened in a new tab comes back to the page. */
  readonly href?: ((path: string) => string) | undefined;
  /** The settings pages there are, now and whenever that changes. */
  readonly onSettingsIndex?: ((index: EmbedSettingsIndex) => void) | undefined;
  readonly onSettingsPathChange?: ((path: string) => void) | undefined;
  /** The app sent the user to a setting: bring the settings forward. */
  readonly onOpenSettings?: ((path: string) => void) | undefined;
  /** The settings sent the user to a thread or another page: bring the main view forward. */
  readonly onOpenMain?: (() => void) | undefined;
  /** Lets agents see and change the page, for the reader who wrote to them from it. */
  readonly page?: EmbedPage | undefined;
}

export interface EmbeddedApp {
  readonly setTheme: (theme: EmbedTheme) => void;
  readonly open: (path: string) => void;
  readonly openSettings: (path: string) => void;
  /** Hands the app a key before the page acts on it. For a page with window shortcuts of its own. */
  readonly handleKey: (event: Event) => void;
}

export async function startEmbeddedApp(
  host: EmbedHost,
  options: EmbedOptions,
): Promise<EmbeddedApp> {
  applyEmbedTheme(options.theme);
  offerPage(options.page);
  // A transcript shown first left the connections off.
  appAtomRegistry.refresh(connectionAtomRuntime);
  trackKeyboardLayout();
  const navigation: EmbedNavigation = {
    onOpenMain: () => options.onOpenMain?.(),
    onOpenSettings: (path) => options.onOpenSettings?.(path),
    onSettingsPathChange: (path) => options.onSettingsPathChange?.(path),
  };
  const history = mainHistory(options.path ?? "/", navigation);
  if (options.href !== undefined) history.createHref = options.href;
  const router = startAppServices(history);
  connectSettings(router, (index) => options.onSettingsIndex?.(index));
  router.subscribe("onResolved", () => options.onPathChange?.(router.state.location.href));
  await router.load();
  await whenLocaleReady();
  const node = document.createElement("div");
  node.className = "t3-embed-app";
  host.root.prepend(node);
  createRoot(node).render(
    <StrictMode>
      <AppRoot router={router} />
    </StrictMode>,
  );
  return {
    setTheme: applyEmbedTheme,
    open: (path) => router.history.push(path),
    openSettings: (path) => showSettings(path, navigation),
    handleKey: host.handleKey,
  };
}
