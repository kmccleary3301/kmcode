// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Runs the outline helper and its polling fallback outside Effect.

import * as NodeChildProcess from "node:child_process";

import type {
  DesktopCuaCursorEvent,
  DesktopCuaDisclosureBounds,
  DesktopCuaDisclosureTarget,
  DesktopCuaHost,
} from "./DesktopCuaHost.ts";

const POLL_INTERVAL_MS = 250;

export interface DesktopCuaWindowFrame {
  readonly bounds: DesktopCuaDisclosureBounds;
  /** False while the window is minimized, hidden, on another Space, or still moving. */
  readonly onScreen: boolean;
  /** Whether the window's app is the one the user is working in. */
  readonly active: boolean;
}

export interface DesktopCuaOutlineLook {
  /** Red, green, and blue up to 255. Each agent has its own. */
  readonly color: readonly [number, number, number];
  /** Relative to the window's top left corner. */
  readonly cursor?: DesktopCuaCursorEvent | undefined;
}

export interface DesktopCuaWindowWatchHandle {
  readonly stop: () => void;
  /** Outlines the window in step with its moves. False when it cannot, so the overlay has to. */
  readonly draw?: ((look: DesktopCuaOutlineLook) => boolean) | undefined;
}

/** Reports the target's frame as it changes, or `undefined` once the window is gone. */
export type DesktopCuaWindowWatch = (
  target: DesktopCuaDisclosureTarget,
  onFrame: (frame: DesktopCuaWindowFrame | undefined) => void,
) => DesktopCuaWindowWatchHandle;

function sameBounds(a: DesktopCuaDisclosureBounds, b: DesktopCuaDisclosureBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Works on every OS, but each look is slow, so the outline stays hidden until a move has ended. */
export function createPollingWindowWatch(host: DesktopCuaHost): DesktopCuaWindowWatch {
  return (target, onFrame) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let bounds = target.bounds;
    // Some observable windows never appear in the window list, so only one seen there can go missing.
    let listed = false;

    const schedule = () => {
      timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
      timer.unref?.();
    };
    const poll = async () => {
      const found = await host.locateWindow(target.pid, target.windowId);
      if (stopped) return;
      if (found.status === "missing" && listed) {
        onFrame(undefined);
        return;
      }
      if (found.status === "found") {
        listed = true;
        const steady = bounds !== undefined && sameBounds(bounds, found.bounds);
        bounds = found.bounds;
        onFrame({ bounds, onScreen: found.onScreen && steady, active: true });
      }
      if (!stopped) schedule();
    };

    if (bounds !== undefined) onFrame({ bounds, onScreen: true, active: true });
    schedule();
    return {
      stop: () => {
        stopped = true;
        clearTimeout(timer);
      },
    };
  };
}

interface HelperEvent {
  readonly type: "window" | "gone";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly onScreen: boolean;
  readonly active: boolean;
}

/** Has the native helper outline the window and report on it, falling back if the helper dies. */
export function createMacosWindowWatch(
  binaryPath: string,
  fallback: DesktopCuaWindowWatch,
): DesktopCuaWindowWatch {
  return (target, onFrame) => {
    let running = true;
    let stopped = false;
    let fallbackHandle: DesktopCuaWindowWatchHandle | undefined;
    let pending = "";
    let drawn: string | undefined;

    const child = NodeChildProcess.spawn(binaryPath, ["--outline-window", target.windowId], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const lost = () => {
      if (!running) return;
      running = false;
      if (!stopped) fallbackHandle = fallback(target, onFrame);
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      // Only the newest line still describes the screen.
      const line = lines.at(-1);
      if (stopped || line === undefined) return;
      const event = JSON.parse(line) as HelperEvent;
      if (event.type === "gone") {
        stopped = true;
        onFrame(undefined);
        return;
      }
      onFrame({
        bounds: { x: event.x, y: event.y, width: event.width, height: event.height },
        onScreen: event.onScreen,
        active: event.active,
      });
    });
    child.stdin.on("error", () => undefined);
    child.once("error", lost);
    child.once("exit", lost);

    return {
      stop: () => {
        stopped = true;
        child.kill();
        fallbackHandle?.stop();
      },
      draw: (look) => {
        if (!running) return false;
        const line = JSON.stringify(look);
        if (line !== drawn) {
          drawn = line;
          child.stdin.write(`${line}\n`);
        }
        return true;
      },
    };
  };
}
