// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Runs the native window helper outside Effect.

import * as NodeChildProcess from "node:child_process";
import type * as NodeStream from "node:stream";

import type { DesktopScrollWindow } from "@kmcode/cua-core/desktop";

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
