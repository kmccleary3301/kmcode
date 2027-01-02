// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Runs the native window helper outside Effect.

import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";

import type { DesktopLaunch, DesktopScrollWindow } from "@kmcode/cua-core/desktop";

/** Tells the worker where the native window helper is. */
export const CUA_MACOS_HELPER_ENV = "T3_CUA_MACOS_HELPER";
const ANSWER_TIMEOUT_MS = 1_000;

/** Lets agents use windows that other windows cover. */
export interface DesktopCuaWindowHolder {
  /**
   * Keeps an app drawing a window while others cover it. Resolves to false if the app believes that
   * nobody can see the window and could not be told otherwise.
   */
  readonly hold: (windowId: string) => Promise<boolean>;
  readonly release: (windowId: string) => void;
  readonly dispose: () => void;
}

interface HeldEvent {
  readonly type: "held";
  readonly windowId: number;
  readonly asleep: boolean;
}

/** One helper holds every window, and lets go of them all when this process exits. */
export function createMacosWindowHolder(
  binaryPath: string,
  answerTimeoutMs = ANSWER_TIMEOUT_MS,
): DesktopCuaWindowHolder {
  let helper:
    | NodeChildProcess.ChildProcessByStdio<NodeStream.Writable, NodeStream.Readable, null>
    | undefined;
  const waiting = new Set<{
    readonly windowId: number;
    readonly answer: (awake: boolean) => void;
  }>();

  const start = () => {
    const child = NodeChildProcess.spawn(binaryPath, ["--hold-windows"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const lost = () => {
      if (helper !== child) return;
      helper = undefined;
      for (const { answer } of waiting) answer(true);
    };
    let pending = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const event = JSON.parse(line) as HeldEvent;
        for (const { windowId, answer } of waiting) {
          if (windowId === event.windowId) answer(!event.asleep);
        }
      }
    });
    child.stdin.on("error", () => undefined);
    child.once("error", lost);
    child.once("exit", lost);
    return child;
  };

  return {
    hold: (windowId) =>
      new Promise((resolve) => {
        helper ??= start();
        const waiter = {
          windowId: Number(windowId),
          answer: (awake: boolean) => {
            clearTimeout(timer);
            waiting.delete(waiter);
            resolve(awake);
          },
        };
        // An app that hangs must not keep the agent from looking at its window.
        const timer = setTimeout(() => waiter.answer(true), answerTimeoutMs);
        waiting.add(waiter);
        helper.stdin.write(`${JSON.stringify({ hold: waiter.windowId })}\n`);
      }),
    release: (windowId) => {
      helper?.stdin.write(`${JSON.stringify({ release: Number(windowId) })}\n`);
    },
    dispose: () => {
      helper?.stdin.end();
    },
  };
}

/** Scrolls a window without moving the user's pointer, even where other windows cover it. */
export function createMacosWindowScroll(binaryPath: string): DesktopScrollWindow {
  return ({ windowId, point, deltaX, deltaY }) =>
    new Promise((resolve) => {
      NodeChildProcess.execFile(
        binaryPath,
        ["--scroll-window", ...[windowId, point.x, point.y, deltaX, deltaY].map(String)],
        (error) => resolve(error === null),
      );
    });
}

/** Starts guarding the user's focus, and resolves to the function that ends it. */
export type DesktopCuaFocusGuard = (launch: DesktopLaunch) => Promise<() => void>;

/** Keeps the user's app in front while another opens, even one that comes forward by itself. */
export function createMacosFocusGuard(binaryPath: string): DesktopCuaFocusGuard {
  return (launch) =>
    new Promise((resolve) => {
      const target = launch.bundleId ?? launch.name ?? launch.urls?.[0];
      const helper = NodeChildProcess.spawn(
        binaryPath,
        ["--keep-focus", ...(target !== undefined ? [target] : [])],
        { stdio: ["pipe", "pipe", "ignore"] },
      );
      let resolved = false;
      const guarding = () => {
        if (resolved) return;
        resolved = true;
        resolve(() => helper.stdin.end());
      };
      helper.stdin.on("error", () => undefined);
      helper.stdout.once("data", guarding);
      helper.once("error", guarding);
      helper.once("exit", guarding);
    });
}

/** Guards user focus against a target PID stealing activation during background input. */
export type DesktopCuaWindowFocusGuard = (pid: number) => Promise<() => void>;

const DEFAULT_WINDOW_FOCUS_GUARD_TAIL_SECONDS = 0.35;

/**
 * Keeps the user's active app in front while sending background input (e.g., AXPress on Chromium
 * web links) to another app's window.
 */
export function createMacosWindowFocusGuard(
  binaryPath: string,
  tailSeconds = DEFAULT_WINDOW_FOCUS_GUARD_TAIL_SECONDS,
): DesktopCuaWindowFocusGuard {
  return (pid) =>
    new Promise((resolve) => {
      const helper = NodeChildProcess.spawn(
        binaryPath,
        ["--keep-focus-pid", String(pid), "--tail", String(tailSeconds)],
        { stdio: ["pipe", "pipe", "ignore"] },
      );
      let resolved = false;
      const guarding = () => {
        if (resolved) return;
        resolved = true;
        resolve(() => helper.stdin.end());
      };
      helper.stdin.on("error", () => undefined);
      helper.stdout.once("data", guarding);
      helper.once("error", guarding);
      helper.once("exit", guarding);
    });
}
