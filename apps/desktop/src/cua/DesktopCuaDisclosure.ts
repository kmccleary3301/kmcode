// oxlint-disable effecttsgo/global-timers -- Optional brief stopped HUD hold timer runs outside Effect.
// oxlint-disable effecttsgo/node-builtin-import -- Resolves sandboxed CUA HUD preload path in Electron main process.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Electron from "electron";

import { CUA_HUD_ACTION_CHANNEL, CUA_HUD_STATE_CHANNEL } from "../ipc/channels.ts";
import type {
  DesktopCuaCursorEvent,
  DesktopCuaDisclosurePhase,
  DesktopCuaDisclosureState,
  DesktopCuaDisclosureTarget,
  DesktopCuaHost,
} from "./DesktopCuaHost.ts";

/**
 * Self-contained 16×16 RGBA monochrome template PNG data URL for the dynamic
 * menu-bar indicator (macOS `setTemplateImage(true)` tints via alpha channel).
 */
export const DESKTOP_CUA_TRAY_TEMPLATE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAM0lEQVR42mNgGGzgP5EYr2ZiLcEqQYpL6WPAfzziBAXxBRx9DKDYCwMTCxQlJIqT8sAAAAVDN8la+6CCAAAAAElFTkSuQmCC";

export const DESKTOP_CUA_OVERLAY_PADDING_PX = 4;
const HUD_WIDTH_PX = 420;
const HUD_HEIGHT_PX = 48;
const HUD_TOP_MARGIN_PX = 12;
const TARGET_TRACK_INTERVAL_MS = 250;

export type DesktopCuaHudAction = "takeover" | "stop";
export type DesktopCuaActionSource = "hud" | "tray";

export interface DesktopCuaDisclosureBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopCuaHudRenderPayload {
  readonly phase: DesktopCuaDisclosurePhase;
  readonly label: string;
  readonly target?: string | undefined;
  readonly color: string;
  readonly pulsing: boolean;
  readonly canTakeOver: boolean;
  readonly canStop: boolean;
}

export type DesktopCuaOverlayPhase = "reading_controls" | "seeing" | "acting" | "paused_human";

export interface DesktopCuaOverlayRenderPayload {
  readonly phase: DesktopCuaOverlayPhase;
  /** The outlined window. The overlay stacks directly above it, under whatever covers it. */
  readonly windowId: string;
  readonly bounds: DesktopCuaDisclosureBounds;
  readonly borderColor: string;
  readonly glowColor: string;
  readonly cursor?:
    | {
        readonly x: number;
        readonly y: number;
        readonly kind: DesktopCuaCursorEvent["kind"];
        readonly timestampMs: number;
      }
    | undefined;
}

export interface DesktopCuaTrayRenderPayload {
  readonly phase: DesktopCuaDisclosurePhase;
  readonly label: string;
  readonly target?: string | undefined;
  readonly tooltip: string;
  readonly canTakeOver: boolean;
}

export interface DesktopCuaDisclosureHudHandle {
  readonly update: (
    payload: DesktopCuaHudRenderPayload,
    targetBounds?: DesktopCuaDisclosureBounds,
  ) => void;
  readonly hide: () => void;
  readonly destroy: () => void;
}

export interface DesktopCuaDisclosureOverlayHandle {
  readonly update: (payload: DesktopCuaOverlayRenderPayload) => void;
  readonly hide: () => void;
  readonly destroy: () => void;
}

export interface DesktopCuaDisclosureTrayHandle {
  readonly update: (payload: DesktopCuaTrayRenderPayload) => void;
  readonly destroy: () => void;
}

export interface DesktopCuaDisclosurePlatform {
  readonly createHud: (
    onAction: (action: DesktopCuaHudAction) => void,
  ) => DesktopCuaDisclosureHudHandle;
  readonly createOverlay: () => DesktopCuaDisclosureOverlayHandle;
  readonly createTray: (
    onAction: (action: DesktopCuaHudAction) => void,
  ) => DesktopCuaDisclosureTrayHandle;
}

export interface ElectronDisclosurePlatformOptions {
  readonly hudPreloadPath?: string | undefined;
}

export interface DesktopCuaDisclosureControllerOptions {
  readonly platform?: DesktopCuaDisclosurePlatform | undefined;
  readonly hudPreloadPath?: string | undefined;
  readonly stoppedHoldMs?: number | undefined;
}

export interface DesktopCuaDisclosureController {
  readonly getState: () => DesktopCuaDisclosureState;
  readonly dispose: () => void;
}

function formatDisclosurePhaseLabel(phase: DesktopCuaDisclosurePhase): string {
  switch (phase) {
    case "reading_controls":
      return "Reading controls";
    case "seeing":
      return "Seeing";
    case "acting":
      return "Acting";
    case "paused_sensitive":
      return "Paused (Sensitive)";
    case "paused_human":
      return "Paused: Human control";
    case "stopped":
      return "Stopped";
    case "idle":
      return "Idle";
  }
}

function truncateText(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxLength - 1))}…`;
}

function formatDisclosureTargetLabel(
  target: DesktopCuaDisclosureTarget | undefined,
): string | undefined {
  if (target === undefined) return undefined;
  const app = target.appName?.trim();
  const title = target.windowTitle?.trim();
  if (app && title && title !== app) {
    return truncateText(`${app}: ${title}`, 56);
  }
  if (app) return truncateText(app, 56);
  if (title) return truncateText(title, 56);
  return `PID ${target.pid}`;
}

function phaseDotColor(phase: DesktopCuaDisclosurePhase): string {
  switch (phase) {
    case "reading_controls":
    case "seeing":
      return "#3b82f6";
    case "acting":
      return "#6366f1";
    case "paused_human":
      return "#f59e0b";
    case "paused_sensitive":
      return "#ef4444";
    case "stopped":
    case "idle":
      return "#94a3b8";
  }
}

function overlayColors(phase: DesktopCuaOverlayPhase): {
  readonly borderColor: string;
  readonly glowColor: string;
} {
  switch (phase) {
    case "reading_controls":
    case "seeing":
      return {
        borderColor: "rgba(59, 130, 246, 0.92)",
        glowColor: "rgba(59, 130, 246, 0.35)",
      };
    case "acting":
      return {
        borderColor: "rgba(99, 102, 241, 0.95)",
        glowColor: "rgba(129, 140, 248, 0.42)",
      };
    case "paused_human":
      return {
        borderColor: "rgba(245, 158, 11, 0.92)",
        glowColor: "rgba(245, 158, 11, 0.32)",
      };
  }
}

export function computeOverlayBounds(
  targetBounds: DesktopCuaDisclosureBounds,
  paddingPx = DESKTOP_CUA_OVERLAY_PADDING_PX,
): DesktopCuaDisclosureBounds {
  return {
    x: Math.round(targetBounds.x - paddingPx),
    y: Math.round(targetBounds.y - paddingPx),
    width: Math.max(1, Math.round(targetBounds.width + paddingPx * 2)),
    height: Math.max(1, Math.round(targetBounds.height + paddingPx * 2)),
  };
}

function buildTrayTooltip(
  phase: DesktopCuaDisclosurePhase,
  label: string,
  targetLabel: string | undefined,
): string {
  if (phase === "paused_sensitive" || targetLabel === undefined) {
    return `KMCode CUA: ${label}`;
  }
  if (phase === "seeing") {
    return `KMCode CUA: Seeing ${targetLabel}`;
  }
  return `KMCode CUA: ${label}: ${targetLabel}`;
}

function isDisclosedPhase(phase: DesktopCuaDisclosurePhase): boolean {
  return phase !== "idle" && phase !== "stopped";
}

function resolveDefaultHudPreloadPath(): string {
  const baseDir = typeof __dirname === "string" ? __dirname : import.meta.dirname;
  const inBaseDir = NodePath.join(baseDir, "cua-hud-preload.cjs");
  if (NodeFS.existsSync(inBaseDir)) return inBaseDir;
  const parentDir = NodePath.resolve(baseDir, "..", "cua-hud-preload.cjs");
  if (NodeFS.existsSync(parentDir)) return parentDir;
  return inBaseDir;
}

function buildHudHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>KMCode CUA Disclosure</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    font: 12px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    user-select: none;
    -webkit-user-select: none;
  }
  body {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px;
  }
  #pill {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 40px;
    padding: 0 10px 0 12px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(15, 23, 42, 0.9);
    color: #f8fafc;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
  }
  #dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    flex: none;
    background: #3b82f6;
  }
  #dot[data-pulsing="true"] {
    animation: cua-pulse 1.4s ease-in-out infinite;
  }
  @keyframes cua-pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.48; transform: scale(0.84); }
  }
  @media (prefers-reduced-motion: reduce) {
    #dot[data-pulsing="true"] { animation: none; }
  }
  #meta {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }
  #status {
    font-weight: 600;
    white-space: nowrap;
    flex: none;
  }
  #target {
    color: rgba(226, 232, 240, 0.76);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  #actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }
  button {
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 999px;
    padding: 4px 10px;
    font: 500 11px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    color: #f8fafc;
    background: rgba(255, 255, 255, 0.1);
    cursor: pointer;
    white-space: nowrap;
  }
  button:hover { background: rgba(255, 255, 255, 0.2); }
  button:focus-visible { outline: 2px solid #60a5fa; outline-offset: 1px; }
  #stop {
    border-color: rgba(248, 113, 113, 0.45);
    background: rgba(239, 68, 68, 0.22);
    color: #fecaca;
  }
  #stop:hover { background: rgba(239, 68, 68, 0.36); }
</style>
</head>
<body>
  <div id="pill" role="status" aria-live="polite">
    <span id="dot" aria-hidden="true"></span>
    <div id="meta">
      <span id="status">Idle</span>
      <span id="target" hidden></span>
    </div>
    <div id="actions">
      <button id="takeover" type="button">Take over (Esc)</button>
      <button id="stop" type="button">Stop</button>
    </div>
  </div>
</body>
</html>`;
}

function buildOverlayHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>KMCode CUA Target Overlay</title>
<style>
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    pointer-events: none;
  }
  #border {
    position: fixed;
    inset: 2px;
    border-radius: 10px;
    border: 2.5px solid rgba(59, 130, 246, 0.92);
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14), 0 0 14px rgba(59, 130, 246, 0.35), inset 0 0 10px rgba(59, 130, 246, 0.18);
    transition: border-color 180ms ease, box-shadow 180ms ease;
    pointer-events: none;
  }
  #cursor {
    position: fixed;
    left: 0;
    top: 0;
    width: 24px;
    height: 24px;
    opacity: 0;
    transform: translate3d(-100px, -100px, 0);
    transition: transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
    filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.38));
    pointer-events: none;
  }
  #ripple {
    position: fixed;
    left: 0;
    top: 0;
    width: 34px;
    height: 34px;
    margin-left: -17px;
    margin-top: -17px;
    border-radius: 50%;
    border: 2px solid rgba(99, 102, 241, 0.92);
    background: rgba(99, 102, 241, 0.18);
    opacity: 0;
    transform: translate3d(-100px, -100px, 0) scale(0.35);
    pointer-events: none;
  }
  @media (prefers-reduced-motion: reduce) {
    #border, #cursor { transition: none; }
  }
</style>
</head>
<body>
  <div id="border"></div>
  <div id="ripple"></div>
  <div id="cursor">
    <svg width="24" height="24" viewBox="0 0 24 24" fill="#ffffff" stroke="#4f46e5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="transform:translate(-3px,-3px)">
      <path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"></path>
    </svg>
  </div>
  <script>
    const borderEl = document.getElementById("border");
    const cursorEl = document.getElementById("cursor");
    const rippleEl = document.getElementById("ripple");
    let lastClickTimestamp = 0;
    let rippleAnim = null;

    window.updateCuaOverlay = (payload) => {
      if (!payload) return;
      borderEl.style.borderColor = payload.borderColor;
      borderEl.style.boxShadow =
        "0 0 0 1px rgba(255,255,255,0.14), 0 0 14px " + payload.glowColor + ", inset 0 0 10px " + payload.glowColor;
      if (payload.cursor) {
        const x = Math.round(payload.cursor.x);
        const y = Math.round(payload.cursor.y);
        cursorEl.style.opacity = "1";
        cursorEl.style.transform = "translate3d(" + x + "px," + y + "px,0)";
        if (payload.cursor.kind === "click" && payload.cursor.timestampMs !== lastClickTimestamp) {
          lastClickTimestamp = payload.cursor.timestampMs;
          if (rippleAnim) rippleAnim.cancel();
          rippleAnim = rippleEl.animate(
            [
              { opacity: 0.9, transform: "translate3d(" + x + "px," + y + "px,0) scale(0.3)" },
              { opacity: 0, transform: "translate3d(" + x + "px," + y + "px,0) scale(1.35)" }
            ],
            { duration: 400, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" }
          );
        }
      } else {
        cursorEl.style.opacity = "0";
      }
    };
  </script>
</body>
</html>`;
}

function positionHudBounds(targetBounds?: DesktopCuaDisclosureBounds): DesktopCuaDisclosureBounds {
  const display =
    targetBounds !== undefined
      ? Electron.screen.getDisplayMatching(targetBounds)
      : Electron.screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const width = Math.min(HUD_WIDTH_PX, Math.max(280, workArea.width - 24));
  const x = Math.round(workArea.x + (workArea.width - width) / 2);
  const y = Math.round(workArea.y + HUD_TOP_MARGIN_PX);
  return { x, y, width, height: HUD_HEIGHT_PX };
}

function applyAlwaysOnTopAndWorkspaces(window: Electron.BrowserWindow): void {
  window.setAlwaysOnTop(true, "screen-saver");
  if (typeof window.setVisibleOnAllWorkspaces === "function") {
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
  }
}

export function createElectronDisclosurePlatform(
  options?: ElectronDisclosurePlatformOptions,
): DesktopCuaDisclosurePlatform {
  const hudPreloadPath = options?.hudPreloadPath ?? resolveDefaultHudPreloadPath();
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Window stacking differs per OS and this runs outside Effect.
  const platform = NodeOS.platform();

  return {
    createHud: (onAction) => {
      const initialBounds = positionHudBounds();
      const window = new Electron.BrowserWindow({
        ...initialBounds,
        alwaysOnTop: true,
        backgroundColor: "#00000000",
        focusable: false,
        frame: false,
        fullscreenable: false,
        hasShadow: false,
        maximizable: false,
        minimizable: false,
        resizable: false,
        show: false,
        skipTaskbar: true,
        title: "KMCode CUA Disclosure",
        transparent: true,
        webPreferences: {
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          preload: hudPreloadPath,
          sandbox: true,
        },
      });
      applyAlwaysOnTopAndWorkspaces(window);
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());

      let loaded = false;
      let shouldBeVisible = false;
      let pendingPayload: DesktopCuaHudRenderPayload | undefined;

      const onIpcAction = (event: Electron.IpcMainEvent, rawAction: unknown) => {
        if (window.isDestroyed()) return;
        if (
          event.sender !== window.webContents ||
          event.senderFrame !== window.webContents.mainFrame
        ) {
          return;
        }
        if (rawAction === "takeover" || rawAction === "stop") {
          onAction(rawAction);
        }
      };

      Electron.ipcMain.on(CUA_HUD_ACTION_CHANNEL, onIpcAction);
      window.once("closed", () => {
        Electron.ipcMain.removeListener(CUA_HUD_ACTION_CHANNEL, onIpcAction);
      });

      const flush = () => {
        if (!loaded || window.isDestroyed()) return;
        if (pendingPayload !== undefined) {
          window.webContents.send(CUA_HUD_STATE_CHANNEL, pendingPayload);
        }
        if (shouldBeVisible) {
          if (!window.isVisible()) window.showInactive();
        } else if (window.isVisible()) {
          window.hide();
        }
      };

      window.webContents.once("did-finish-load", () => {
        loaded = true;
        flush();
      });

      void window
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildHudHtml())}`)
        .catch(() => undefined);

      return {
        update: (payload, targetBounds) => {
          if (window.isDestroyed()) return;
          pendingPayload = payload;
          shouldBeVisible = true;
          const nextBounds = positionHudBounds(targetBounds);
          const current = window.getBounds();
          if (
            current.x !== nextBounds.x ||
            current.y !== nextBounds.y ||
            current.width !== nextBounds.width ||
            current.height !== nextBounds.height
          ) {
            window.setBounds(nextBounds, false);
          }
          flush();
        },
        hide: () => {
          shouldBeVisible = false;
          pendingPayload = undefined;
          if (!window.isDestroyed() && window.isVisible()) {
            window.hide();
          }
        },
        destroy: () => {
          shouldBeVisible = false;
          Electron.ipcMain.removeListener(CUA_HUD_ACTION_CHANNEL, onIpcAction);
          if (!window.isDestroyed()) {
            window.destroy();
          }
        },
      };
    },

    createOverlay: () => {
      const window = new Electron.BrowserWindow({
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        backgroundColor: "#00000000",
        focusable: false,
        frame: false,
        fullscreenable: false,
        hasShadow: false,
        maximizable: false,
        minimizable: false,
        // Keep resizable true so Electron on Windows does not clamp programmatic setBounds across DPI targets.
        resizable: true,
        show: false,
        skipTaskbar: true,
        title: "KMCode CUA Target Overlay",
        transparent: true,
        webPreferences: {
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      window.setVisibleOnAllWorkspaces(false, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      if (platform === "darwin") window.setHiddenInMissionControl(true);
      window.setIgnoreMouseEvents(true);
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());

      let loaded = false;
      // Tracked here because macOS reports a fully covered window as not visible.
      let shown = false;
      let pendingPayload: DesktopCuaOverlayRenderPayload | undefined;
      let renderedPayload: string | undefined;

      const hideWindow = () => {
        if (!shown || window.isDestroyed()) return;
        shown = false;
        window.hide();
      };

      const flush = () => {
        if (!loaded || window.isDestroyed() || pendingPayload === undefined) return;
        const payload = JSON.stringify(pendingPayload);
        if (payload !== renderedPayload) {
          renderedPayload = payload;
          void window.webContents
            .executeJavaScript(`window.updateCuaOverlay(${payload})`)
            .catch(() => undefined);
        }
        try {
          // Elsewhere moveAbove also shows the window, without it first appearing over everything.
          if (!shown && platform === "linux") window.showInactive();
          shown = true;
          window.moveAbove(`window:${pendingPayload.windowId}:0`);
        } catch {
          // The target is gone, or the platform cannot stack against another app's window.
          hideWindow();
        }
      };

      window.webContents.once("did-finish-load", () => {
        loaded = true;
        flush();
      });

      void window
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildOverlayHtml())}`)
        .catch(() => undefined);

      return {
        update: (payload) => {
          if (window.isDestroyed()) return;
          pendingPayload = payload;
          const current = window.getBounds();
          const next = payload.bounds;
          if (
            current.x !== next.x ||
            current.y !== next.y ||
            current.width !== next.width ||
            current.height !== next.height
          ) {
            window.setBounds(next, false);
          }
          flush();
        },
        hide: () => {
          pendingPayload = undefined;
          hideWindow();
        },
        destroy: () => {
          if (!window.isDestroyed()) {
            window.destroy();
          }
        },
      };
    },

    createTray: (onAction) => {
      const icon = Electron.nativeImage.createFromDataURL(DESKTOP_CUA_TRAY_TEMPLATE_PNG_DATA_URL);
      icon.setTemplateImage(true);
      const tray = new Electron.Tray(icon);

      return {
        update: (payload) => {
          if (tray.isDestroyed()) return;
          tray.setToolTip(payload.tooltip);
          const statusTitle =
            payload.target !== undefined ? `${payload.label}: ${payload.target}` : payload.label;
          tray.setContextMenu(
            Electron.Menu.buildFromTemplate([
              { label: statusTitle, enabled: false },
              { type: "separator" },
              {
                label: "Take over (Esc)",
                enabled: payload.canTakeOver,
                click: () => onAction("takeover"),
              },
              {
                label: "Stop desktop control",
                click: () => onAction("stop"),
              },
            ]),
          );
        },
        destroy: () => {
          if (!tray.isDestroyed()) {
            tray.destroy();
          }
        },
      };
    },
  };
}

function sameBounds(
  a: DesktopCuaDisclosureBounds | undefined,
  b: DesktopCuaDisclosureBounds | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function createDesktopCuaDisclosureController(
  host: DesktopCuaHost,
  options?: DesktopCuaDisclosureControllerOptions,
): DesktopCuaDisclosureController {
  const platform =
    options?.platform ??
    createElectronDisclosurePlatform({
      hudPreloadPath: options?.hudPreloadPath,
    });
  const stoppedHoldMs = Math.max(0, options?.stoppedHoldMs ?? 0);

  let hud: DesktopCuaDisclosureHudHandle | undefined;
  let overlay: DesktopCuaDisclosureOverlayHandle | undefined;
  let tray: DesktopCuaDisclosureTrayHandle | undefined;
  let disposed = false;
  let hadDisclosedPhase = false;
  let stoppedHoldTimer: ReturnType<typeof setTimeout> | undefined;
  let trackTimer: ReturnType<typeof setTimeout> | undefined;
  let tracking = false;
  let lastState = host.getDisclosureState();

  const clearStoppedTimer = () => {
    if (stoppedHoldTimer !== undefined) {
      clearTimeout(stoppedHoldTimer);
      stoppedHoldTimer = undefined;
    }
  };

  const destroyTray = () => {
    if (tray === undefined) return;
    const handle = tray;
    tray = undefined;
    try {
      handle.destroy();
    } catch {
      // Best-effort tray teardown.
    }
  };

  const handleAction = (action: DesktopCuaHudAction, source: DesktopCuaActionSource) => {
    if (disposed || host.disposed) return;
    if (action === "takeover") {
      host.interruptForHumanTakeover({
        reason: source === "tray" ? "tray_takeover" : "hud_takeover",
      });
      return;
    }
    const reason = source === "tray" ? "tray_stop" : "hud_stop";
    host.interruptForHumanTakeover({ reason });
    host.endLease(reason);
  };

  const syncOverlay = (state: DesktopCuaDisclosureState) => {
    const target = state.target;
    if (
      state.phase === "paused_sensitive" ||
      target?.bounds === undefined ||
      target.onScreen === false
    ) {
      overlay?.hide();
      return;
    }

    const overlayPhase = state.phase as DesktopCuaOverlayPhase;
    const overlayBounds = computeOverlayBounds(target.bounds);
    const colors = overlayColors(overlayPhase);
    const relativeCursor =
      overlayPhase !== "paused_human" && state.cursor !== undefined
        ? {
            x: state.cursor.x - overlayBounds.x,
            y: state.cursor.y - overlayBounds.y,
            kind: state.cursor.kind,
            timestampMs: state.cursor.timestampMs,
          }
        : undefined;

    overlay ??= platform.createOverlay();
    overlay.update({
      phase: overlayPhase,
      windowId: target.windowId,
      bounds: overlayBounds,
      borderColor: colors.borderColor,
      glowColor: colors.glowColor,
      ...(relativeCursor !== undefined ? { cursor: relativeCursor } : {}),
    });
  };

  const stopTracking = () => {
    tracking = false;
    if (trackTimer !== undefined) {
      clearTimeout(trackTimer);
      trackTimer = undefined;
    }
  };

  // Neither the target moving nor another window covering it reaches the host as an event.
  const trackTarget = async () => {
    trackTimer = undefined;
    const previous = lastState.target;
    const state = await host.refreshDisclosureTarget();
    if (!tracking) return;
    lastState = state;
    const moved =
      previous?.windowId === state.target?.windowId &&
      !sameBounds(previous?.bounds, state.target?.bounds);
    // A trailing outline looks detached, so it stays hidden until the window settles.
    if (moved) overlay?.hide();
    else syncOverlay(state);
    scheduleTracking();
  };

  const scheduleTracking = () => {
    if (trackTimer !== undefined) return;
    trackTimer = setTimeout(() => void trackTarget(), TARGET_TRACK_INTERVAL_MS);
    trackTimer.unref?.();
  };

  const applyState = (state: DesktopCuaDisclosureState) => {
    if (disposed) return;
    lastState = state;
    clearStoppedTimer();

    const isIdleBackgroundPause =
      !hadDisclosedPhase &&
      state.target === undefined &&
      (state.phase === "paused_sensitive" || state.phase === "paused_human");

    if (!isDisclosedPhase(state.phase) || isIdleBackgroundPause) {
      stopTracking();
      overlay?.hide();
      destroyTray();
      if (state.phase === "stopped" && stoppedHoldMs > 0 && hadDisclosedPhase) {
        hadDisclosedPhase = false;
        hud ??= platform.createHud((action) => handleAction(action, "hud"));
        hud.update({
          phase: "stopped",
          label: formatDisclosurePhaseLabel("stopped"),
          color: phaseDotColor("stopped"),
          pulsing: false,
          canTakeOver: false,
          canStop: false,
        });
        stoppedHoldTimer = setTimeout(() => {
          stoppedHoldTimer = undefined;
          if (!disposed) hud?.hide();
        }, stoppedHoldMs);
        stoppedHoldTimer.unref?.();
      } else {
        hadDisclosedPhase = false;
        hud?.hide();
      }
      return;
    }

    hadDisclosedPhase = true;
    const label = formatDisclosurePhaseLabel(state.phase);
    const isSensitive = state.phase === "paused_sensitive";
    const targetLabel = isSensitive ? undefined : formatDisclosureTargetLabel(state.target);
    const canTakeOver = state.active;

    hud ??= platform.createHud((action) => handleAction(action, "hud"));
    hud.update(
      {
        phase: state.phase,
        label,
        ...(targetLabel !== undefined ? { target: targetLabel } : {}),
        color: phaseDotColor(state.phase),
        pulsing: state.active,
        canTakeOver,
        canStop: true,
      },
      isSensitive ? undefined : state.target?.bounds,
    );

    tray ??= platform.createTray((action) => handleAction(action, "tray"));
    tray.update({
      phase: state.phase,
      label,
      ...(targetLabel !== undefined ? { target: targetLabel } : {}),
      tooltip: buildTrayTooltip(state.phase, label, targetLabel),
      canTakeOver,
    });

    syncOverlay(state);
    if (isSensitive || state.target === undefined) {
      stopTracking();
    } else if (!tracking) {
      tracking = true;
      scheduleTracking();
    }
  };

  const unsubscribe = host.subscribeDisclosure(applyState);
  if (isDisclosedPhase(lastState.phase)) {
    applyState(lastState);
  }

  return {
    getState: () => lastState,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      clearStoppedTimer();
      stopTracking();
      unsubscribe();
      const hudToDestroy = hud;
      const overlayToDestroy = overlay;
      hud = undefined;
      overlay = undefined;
      destroyTray();
      try {
        overlayToDestroy?.destroy();
      } catch {
        // Best-effort overlay teardown.
      }
      try {
        hudToDestroy?.destroy();
      } catch {
        // Best-effort HUD teardown.
      }
    },
  };
}
