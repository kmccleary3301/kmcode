import type { ConfirmDialogOptions, ContextMenuItem, LocalApi } from "@t3tools/contracts";

import { requestConfirmDialog } from "./confirmDialog";
import { dismissContextMenu, showContextMenuFallback } from "./contextMenuFallback";
import { readBrowserClientSettings, writeBrowserClientSettings } from "./clientPersistenceStorage";
import { focusedThreadPopoutWindow } from "./threadPopoutStore";

function currentDesktopBridge() {
  return focusedThreadPopoutWindow()?.desktopBridge ?? window.desktopBridge;
}

let cachedApi: LocalApi | undefined;

function createBrowserLocalApi(): LocalApi {
  return {
    dialogs: {
      pickFolder: async (options) => {
        const bridge = currentDesktopBridge();
        if (!bridge) return null;
        return bridge.pickFolder(options);
      },
      confirm: async (message, options?: ConfirmDialogOptions) => {
        const ownerWindow = focusedThreadPopoutWindow() ?? window;
        return requestConfirmDialog(message, options, ownerWindow) ?? false;
      },
    },
    shell: {
      openExternal: async (url) => {
        const bridge = currentDesktopBridge();
        if (bridge) {
          const opened = await bridge.openExternal(url);
          if (!opened) throw new Error("Unable to open link.");
          return;
        }
        window.open(url, "_blank", "noopener,noreferrer");
      },
      openSystemSettings: async (pane) => {
        const bridge = currentDesktopBridge();
        if (!bridge?.openSystemSettings) {
          throw new Error("Unable to open System Settings.");
        }
        const opened = await bridge.openSystemSettings(pane);
        if (!opened) throw new Error("Unable to open System Settings.");
      },
    },
    contextMenu: {
      show: async <T extends string>(
        items: readonly ContextMenuItem<T>[],
        position?: { x: number; y: number },
      ): Promise<T | null> => {
        const bridge = currentDesktopBridge();
        if (bridge) return bridge.showContextMenu(items, position);
        return showContextMenuFallback(items, position);
      },
      close: async () => {
        if (!currentDesktopBridge()) dismissContextMenu();
      },
    },
    persistence: {
      getClientSettings: async () => {
        const bridge = currentDesktopBridge();
        if (bridge) return bridge.getClientSettings();
        return readBrowserClientSettings();
      },
      setClientSettings: async (settings) => {
        const bridge = currentDesktopBridge();
        if (bridge) return bridge.setClientSettings(settings);
        writeBrowserClientSettings(settings);
      },
    },
  };
}

export function createLocalApi(): LocalApi {
  return createBrowserLocalApi();
}

export function readLocalApi(): LocalApi | undefined {
  if (typeof window === "undefined") return undefined;
  if (cachedApi) return cachedApi;

  cachedApi = createLocalApi();
  return cachedApi;
}

export function ensureLocalApi(): LocalApi {
  const api = readLocalApi();
  if (!api) {
    throw new Error("Local API not found");
  }
  return api;
}
