// oxlint-disable effecttsgo/global-timers -- Optional brief stopped HUD hold timer runs outside Effect.
// oxlint-disable effecttsgo/node-builtin-import -- Resolves sandboxed CUA HUD preload path in Electron main process.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Electron from "electron";

import { CUA_HUD_ACTION_CHANNEL, CUA_HUD_STATE_CHANNEL } from "../ipc/channels.ts";
import type {
  DesktopCuaAgentWindow,
  DesktopCuaDisclosureBounds,
  DesktopCuaDisclosurePhase,
  DesktopCuaDisclosureState,
  DesktopCuaDisclosureTarget,
  DesktopCuaHost,
} from "./DesktopCuaHost.ts";
import {
  createPollingWindowWatch,
  type DesktopCuaOutlineLook,
  type DesktopCuaWindowFrame,
  type DesktopCuaWindowWatch,
  type DesktopCuaWindowWatchHandle,
} from "./DesktopCuaWindowWatch.ts";

/**
 * Self-contained 16×16 RGBA monochrome template PNG data URL for the dynamic
 * menu-bar indicator (macOS `setTemplateImage(true)` tints via alpha channel).
 */
export const DESKTOP_CUA_TRAY_TEMPLATE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAM0lEQVR42mNgGGzgP5EYr2ZiLcEqQYpL6WPAfzziBAXxBRx9DKDYCwMTCxQlJIqT8sAAAAVDN8la+6CCAAAAAElFTkSuQmCC";

const HUD_WIDTH_PX = 420;
const HUD_HEIGHT_PX = 48;
const HUD_TOP_MARGIN_PX = 12;

export type DesktopCuaHudAction = "takeover" | "stop";
export type DesktopCuaActionSource = "hud" | "tray";

export interface DesktopCuaHudRenderPayload {
  readonly phase: DesktopCuaDisclosurePhase;
  readonly label: string;
  readonly target?: string | undefined;
  readonly color: string;
  readonly pulsing: boolean;
  readonly canTakeOver: boolean;
  readonly canStop: boolean;
}

export interface DesktopCuaOverlayRenderPayload extends DesktopCuaOutlineLook {
  /** The outlined window. The overlay stacks directly above it, under whatever covers it. */
  readonly windowId: string;
  /** Exactly the window's own frame, so the outline is covered wherever the window's edge is. */
  readonly bounds: DesktopCuaDisclosureBounds;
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
  readonly watchWindow?: DesktopCuaWindowWatch | undefined;
}

interface AgentOutline {
  agent: DesktopCuaAgentWindow;
  frame: DesktopCuaWindowFrame | undefined;
  handle: DesktopCuaWindowWatchHandle | undefined;
  /** Stands in when the watch cannot draw. */
  overlay: DesktopCuaDisclosureOverlayHandle | undefined;
}

export interface DesktopCuaDisclosureController {
  readonly getState: () => DesktopCuaDisclosureState;
  readonly dispose: () => void;
}

function windowKey(target: DesktopCuaDisclosureTarget): string {
  return `${target.pid}:${target.windowId}`;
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

type AgentColor = DesktopCuaOutlineLook["color"];

/** One per agent working at the same time. Amber is left out because it means paused. */
const AGENT_COLORS: ReadonlyArray<AgentColor> = [
  [59, 130, 246],
  [236, 72, 153],
  [16, 185, 129],
  [139, 92, 246],
  [6, 182, 212],
  [132, 204, 22],
];
const PAUSED_COLOR: AgentColor = [245, 158, 11];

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

function buildOverlayHtml(cornerRadiusPx: number): string {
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
    inset: 0;
    border-radius: ${cornerRadiusPx}px;
    border: 2.5px solid rgb(var(--agent) / 0.92);
    box-shadow: inset 0 0 10px rgb(var(--agent) / 0.35);
  }
  #cursor {
    position: fixed;
    left: 0;
    top: 0;
    opacity: 0;
    transition: transform 0ms cubic-bezier(0.45, 0.05, 0.1, 1), opacity 180ms ease;
  }
  #cursor > * {
    position: absolute;
  }
  #halo {
    inset: -20px;
    width: 52px;
    height: 52px;
    background: radial-gradient(closest-side, rgb(var(--agent) / 0.5), rgb(var(--agent) / 0.2) 50%, transparent);
  }
  #ripple {
    inset: -18px;
    box-sizing: border-box;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: 2px solid rgb(var(--agent) / 0.92);
    background: rgb(var(--agent) / 0.2);
    opacity: 0;
  }
  #arrow {
    overflow: visible;
    fill: color-mix(in srgb, rgb(var(--agent)) 70%, white);
    fill-opacity: 0.6;
    stroke: white;
    stroke-width: 1.75;
    stroke-linejoin: round;
    transform-box: view-box;
    transform-origin: 0 0;
    filter: drop-shadow(0 1px 1.75px rgb(0 0 0 / 0.45));
  }
</style>
</head>
<body>
  <div id="border"></div>
  <div id="cursor">
    <div id="halo"></div>
    <div id="ripple"></div>
    <svg id="arrow" width="20" height="20" viewBox="0 0 20 20">
      <path d="M2.2 4.0Q1.3 1.3 4.0 2.2L14.8 5.7Q17.1 6.5 15.1 7.9L12.0 10.0Q10.8 10.8 10.0 12.0L7.9 15.1Q6.5 17.1 5.7 14.8Z"></path>
    </svg>
  </div>
  <script>
    const cursorEl = document.getElementById("cursor");
    const arrowEl = document.getElementById("arrow");
    const rippleEl = document.getElementById("ripple");
    const stillMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let shown = null;

    // Matches AgentCursor in native/cua-live-preview/WindowOutline.swift.
    const turn = (degrees, offsets, options) =>
      arrowEl.animate(
        degrees.map((angle, index) => ({ rotate: angle + "deg", offset: offsets[index] })),
        options,
      );

    window.updateCuaOverlay = (payload) => {
      document.documentElement.style.setProperty("--agent", payload.color.join(" "));
      const next = payload.cursor;
      if (!next) {
        shown = null;
        cursorEl.style.opacity = "0";
        return;
      }
      if (shown && shown.timestampMs === next.timestampMs) return;
      const x = Math.round(next.x);
      const y = Math.round(next.y);
      const dx = shown ? x - shown.x : 0;
      const dy = shown ? y - shown.y : 0;
      const still = stillMotion.matches;
      const distance = Math.hypot(dx, dy);
      const travel = still || distance <= 1 ? 0 : Math.min(650, 240 + distance / 1.5);
      shown = { x, y, timestampMs: next.timestampMs };
      cursorEl.style.transitionDuration = travel + "ms, 180ms";
      cursorEl.style.transform = "translate(" + x + "px," + y + "px)";
      cursorEl.style.opacity = "1";

      for (const animation of arrowEl.getAnimations()) animation.cancel();
      if (travel > 0) {
        const lean = 17 * Math.max(-1, Math.min(1, (dx - dy) / 320));
        turn([0, lean, -lean * 0.3, 0], [0, 0.35, 0.82, 1], { duration: travel * 1.3 });
      }
      if (next.kind === "click") {
        rippleEl.animate(
          [{ opacity: 0.9, scale: 0.25 }, { opacity: 0, scale: 1.3 }],
          { duration: 450, delay: travel, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
        if (!still) {
          arrowEl.animate(
            [{ scale: 1 }, { scale: 0.78, offset: 0.3 }, { scale: 1.05, offset: 0.7 }, { scale: 1 }],
            { duration: 320, delay: travel },
          );
        }
      } else if (!still) {
        turn([0, 10, -7, 5, -3, 0], [], { duration: 600, delay: travel });
      }
      if (!still) {
        turn([0, 6, -5, 3, 0, 0], [0, 0.1, 0.21, 0.32, 0.42, 1], {
          duration: 3200,
          delay: travel + 1400,
          iterations: Infinity,
        });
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
        // A panel takes clicks without making KM Code the active app.
        ...(platform === "darwin" ? { type: "panel" } : {}),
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
        const { bounds: _bounds, windowId, ...drawn } = pendingPayload;
        const payload = JSON.stringify(drawn);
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
          window.moveAbove(`window:${windowId}:0`);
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
        .loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent(buildOverlayHtml(platform === "win32" ? 8 : 10))}`,
        )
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
                label: "Take over",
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

function roundBounds(bounds: DesktopCuaDisclosureBounds): DesktopCuaDisclosureBounds {
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(1, Math.round(bounds.width)),
    height: Math.max(1, Math.round(bounds.height)),
  };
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
  const watchWindow = options?.watchWindow ?? createPollingWindowWatch(host);

  let hud: DesktopCuaDisclosureHudHandle | undefined;
  const spareOverlays: Array<DesktopCuaDisclosureOverlayHandle> = [];
  let tray: DesktopCuaDisclosureTrayHandle | undefined;
  let disposed = false;
  let hadDisclosedPhase = false;
  let stoppedHoldTimer: ReturnType<typeof setTimeout> | undefined;
  const outlines = new Map<string, AgentOutline>();
  /** The outline of the window the host's phase, HUD, and Escape apply to. */
  let current: AgentOutline | undefined;
  const agentColors = new Map<string | undefined, AgentColor>();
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

  /** An agent keeps its color until another one is already using it. */
  const colorOf = (threadId: string | undefined): AgentColor => {
    const taken = new Set<AgentColor | undefined>();
    for (const { agent } of outlines.values()) {
      if (agent.target.threadId !== threadId) taken.add(agentColors.get(agent.target.threadId));
    }
    const own = agentColors.get(threadId);
    if (own !== undefined && !taken.has(own)) return own;
    const color = AGENT_COLORS.find((candidate) => !taken.has(candidate)) ?? AGENT_COLORS[0]!;
    agentColors.set(threadId, color);
    return color;
  };

  const syncOutline = (outline: AgentOutline) => {
    const { target, cursor } = outline.agent;
    const paused = outline === current && lastState.phase === "paused_human";
    // The cursor was placed against the window as observed, which may have moved since.
    const observedAt = target.bounds ?? outline.frame?.bounds;
    const look: DesktopCuaOutlineLook = {
      color: paused ? PAUSED_COLOR : colorOf(target.threadId),
      ...(!paused && cursor !== undefined && observedAt !== undefined
        ? { cursor: { ...cursor, x: cursor.x - observedAt.x, y: cursor.y - observedAt.y } }
        : {}),
    };
    if (outline.handle?.draw?.(look) === true || outline.frame?.onScreen !== true) {
      outline.overlay?.hide();
      return;
    }

    outline.overlay ??= spareOverlays.pop() ?? platform.createOverlay();
    outline.overlay.update({
      windowId: target.windowId,
      bounds: roundBounds(outline.frame.bounds),
      ...look,
    });
  };

  const syncHud = (state: DesktopCuaDisclosureState) => {
    // Over other apps the HUD would sit on the user's own work. The tray keeps both controls.
    if (current !== undefined && current.frame?.active !== true) {
      hud?.hide();
      return;
    }
    const isSensitive = state.phase === "paused_sensitive";
    const targetLabel = isSensitive ? undefined : formatDisclosureTargetLabel(state.target);
    hud ??= platform.createHud((action) => handleAction(action, "hud"));
    hud.update(
      {
        phase: state.phase,
        label: formatDisclosurePhaseLabel(state.phase),
        ...(targetLabel !== undefined ? { target: targetLabel } : {}),
        color: phaseDotColor(state.phase),
        pulsing: state.active,
        canTakeOver: state.active,
        canStop: true,
      },
      isSensitive ? undefined : (current?.frame?.bounds ?? state.target?.bounds),
    );
  };

  const removeOutline = (key: string, outline: AgentOutline) => {
    outlines.delete(key);
    if (current === outline) current = undefined;
    outline.handle?.stop();
    if (outline.overlay !== undefined) {
      outline.overlay.hide();
      spareOverlays.push(outline.overlay);
    }
  };

  const outlineAgent = (agent: DesktopCuaAgentWindow, isCurrent: boolean) => {
    const key = windowKey(agent.target);
    const existing = outlines.get(key);
    if (existing !== undefined) {
      existing.agent = agent;
      if (isCurrent && current !== existing) {
        current = existing;
        if (existing.frame !== undefined) host.setDisclosureTargetActive(existing.frame.active);
      }
      return;
    }
    const outline: AgentOutline = {
      agent,
      frame: undefined,
      handle: undefined,
      overlay: undefined,
    };
    outlines.set(key, outline);
    if (isCurrent) current = outline;
    const handle = watchWindow(agent.target, (frame) => {
      if (outlines.get(key) !== outline) return;
      if (frame === undefined) {
        host.endLease("target_closed", outline.agent.target.threadId);
        return;
      }
      const activeChanged = outline.frame?.active !== frame.active;
      outline.frame = frame;
      if (outline === current) host.setDisclosureTargetActive(frame.active);
      // A frame reported while the watch starts is drawn by the caller.
      if (outline.handle === undefined) return;
      if (activeChanged && outline === current) syncHud(lastState);
      syncOutline(outline);
    });
    if (outlines.get(key) === outline) outline.handle = handle;
    else handle.stop();
  };

  const outlineAgents = (state: DesktopCuaDisclosureState) => {
    const others = state.others ?? [];
    const keep = new Set(others.map((agent) => windowKey(agent.target)));
    if (state.target !== undefined) keep.add(windowKey(state.target));
    for (const [key, outline] of outlines) {
      if (!keep.has(key)) removeOutline(key, outline);
    }
    for (const agent of others) outlineAgent(agent, false);
    if (state.target !== undefined) {
      outlineAgent({ target: state.target, cursor: state.cursor }, true);
    }
  };

  const removeOutlines = () => {
    for (const [key, outline] of outlines) removeOutline(key, outline);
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
      removeOutlines();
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

    tray ??= platform.createTray((action) => handleAction(action, "tray"));
    tray.update({
      phase: state.phase,
      label,
      ...(targetLabel !== undefined ? { target: targetLabel } : {}),
      tooltip: buildTrayTooltip(state.phase, label, targetLabel),
      canTakeOver: state.active,
    });

    if (isSensitive) removeOutlines();
    else outlineAgents(state);
    syncHud(state);
    for (const outline of outlines.values()) syncOutline(outline);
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
      removeOutlines();
      unsubscribe();
      const hudToDestroy = hud;
      hud = undefined;
      destroyTray();
      for (const overlay of spareOverlays.splice(0)) {
        try {
          overlay.destroy();
        } catch {
          // Best-effort overlay teardown.
        }
      }
      try {
        hudToDestroy?.destroy();
      } catch {
        // Best-effort HUD teardown.
      }
    },
  };
}
