// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Spawns the native macOS ScreenCaptureKit helper child process outside Effect with bounded startup/stop timers.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  SC_STREAM_ERROR_SYSTEM_STOPPED,
  SC_STREAM_ERROR_USER_STOPPED,
  type DesktopLivePreviewFrame,
  type DesktopLivePreviewSessionBinding,
  type DesktopLivePreviewStreamCallbacks,
  type DesktopLivePreviewStreamError,
  type DesktopLivePreviewStreamHandle,
  type DesktopLivePreviewTransport,
} from "./DesktopLivePreviewStream.ts";

export const MACOS_CUA_LIVE_PREVIEW_BINARY_NAME = "t3-cua-live-preview";
export const MACOS_CUA_LIVE_PREVIEW_RESOURCE_DIR = "cua-live-preview";

const DEFAULT_FPS = 4;
const DEFAULT_MAX_WIDTH = 960;
const DEFAULT_JPEG_QUALITY = 0.72;
const DEFAULT_STARTUP_TIMEOUT_MS = 5_000;
const DEFAULT_STOP_FORCE_KILL_MS = 500;
const MAX_LINE_BUFFER_BYTES = 16 * 1024 * 1024;

export interface MacosCuaLivePreviewBinaryLookup {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly rootDir: string;
  readonly arch: string;
}

export function resolveMacosCuaLivePreviewBinaryPath(
  lookup: MacosCuaLivePreviewBinaryLookup,
): string | undefined {
  if (lookup.platform !== "darwin") {
    return undefined;
  }
  const candidate = lookup.isPackaged
    ? NodePath.join(
        lookup.resourcesPath,
        MACOS_CUA_LIVE_PREVIEW_RESOURCE_DIR,
        MACOS_CUA_LIVE_PREVIEW_BINARY_NAME,
      )
    : NodePath.join(
        lookup.rootDir,
        "native",
        "cua-live-preview",
        "build",
        lookup.arch,
        MACOS_CUA_LIVE_PREVIEW_BINARY_NAME,
      );
  try {
    NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    return candidate;
  } catch {
    return undefined;
  }
}

export type MacosScreenCaptureKitSpawn = (
  command: string,
  args: ReadonlyArray<string>,
) => NodeChildProcess.ChildProcess;

export interface MacosScreenCaptureKitTransportOptions {
  readonly binaryPath: string;
  readonly fps?: number | undefined;
  readonly maxWidth?: number | undefined;
  readonly jpegQuality?: number | undefined;
  readonly startupTimeoutMs?: number | undefined;
  readonly stopForceKillMs?: number | undefined;
  readonly spawn?: MacosScreenCaptureKitSpawn | undefined;
}

interface ParsedReadyEvent {
  readonly type: "ready";
  readonly windowId: number;
  readonly pid: number;
  readonly width: number;
  readonly height: number;
  readonly appName?: string | undefined;
  readonly windowTitle?: string | undefined;
}

interface ParsedFrameEvent {
  readonly type: "frame";
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly width: number;
  readonly height: number;
  readonly cornerRadius?: number | undefined;
  readonly timestampMs: number;
  readonly sequence: number;
}

interface ParsedErrorEvent {
  readonly type: "error";
  readonly kind: "user_stopped" | "system_stopped" | "transport_error";
  readonly code?: number | undefined;
  readonly message?: string | undefined;
}

interface ParsedStoppedEvent {
  readonly type: "stopped";
  readonly reason?: string | undefined;
}

type ParsedHelperEvent =
  | ParsedReadyEvent
  | ParsedFrameEvent
  | ParsedErrorEvent
  | ParsedStoppedEvent;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseHelperLine(rawLine: string): ParsedHelperEvent | undefined {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || typeof parsed.type !== "string") return undefined;

  if (parsed.type === "ready") {
    if (
      typeof parsed.windowId !== "number" ||
      typeof parsed.pid !== "number" ||
      typeof parsed.width !== "number" ||
      typeof parsed.height !== "number"
    ) {
      return undefined;
    }
    return {
      type: "ready",
      windowId: parsed.windowId,
      pid: parsed.pid,
      width: parsed.width,
      height: parsed.height,
      ...(typeof parsed.appName === "string" ? { appName: parsed.appName } : {}),
      ...(typeof parsed.windowTitle === "string" ? { windowTitle: parsed.windowTitle } : {}),
    };
  }

  if (parsed.type === "frame") {
    if (
      typeof parsed.mimeType !== "string" ||
      typeof parsed.dataBase64 !== "string" ||
      typeof parsed.width !== "number" ||
      typeof parsed.height !== "number" ||
      typeof parsed.timestampMs !== "number" ||
      typeof parsed.sequence !== "number"
    ) {
      return undefined;
    }
    return {
      type: "frame",
      mimeType: parsed.mimeType,
      dataBase64: parsed.dataBase64,
      width: parsed.width,
      height: parsed.height,
      ...(typeof parsed.cornerRadius === "number" ? { cornerRadius: parsed.cornerRadius } : {}),
      timestampMs: parsed.timestampMs,
      sequence: parsed.sequence,
    };
  }

  if (parsed.type === "error") {
    const code = typeof parsed.code === "number" ? parsed.code : undefined;
    const rawKind = parsed.kind;
    const kind: ParsedErrorEvent["kind"] =
      rawKind === "user_stopped" || code === SC_STREAM_ERROR_USER_STOPPED
        ? "user_stopped"
        : rawKind === "system_stopped" || code === SC_STREAM_ERROR_SYSTEM_STOPPED
          ? "system_stopped"
          : "transport_error";
    return {
      type: "error",
      kind,
      ...(code !== undefined ? { code } : {}),
      ...(typeof parsed.message === "string" ? { message: parsed.message } : {}),
    };
  }

  if (parsed.type === "stopped") {
    return {
      type: "stopped",
      ...(typeof parsed.reason === "string" ? { reason: parsed.reason } : {}),
    };
  }

  return undefined;
}

/**
 * Window-filtered macOS ScreenCaptureKit live-preview transport backed by the
 * bundled `t3-cua-live-preview` Swift helper.
 */
export function createMacosScreenCaptureKitTransport(
  options: MacosScreenCaptureKitTransportOptions,
): DesktopLivePreviewTransport {
  const fps = options.fps ?? DEFAULT_FPS;
  const maxWidth = options.maxWidth ?? DEFAULT_MAX_WIDTH;
  const jpegQuality = options.jpegQuality ?? DEFAULT_JPEG_QUALITY;
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const stopForceKillMs = options.stopForceKillMs ?? DEFAULT_STOP_FORCE_KILL_MS;
  const spawnImpl: MacosScreenCaptureKitSpawn =
    options.spawn ??
    ((command, args) =>
      NodeChildProcess.spawn(command, [...args], {
        stdio: ["pipe", "pipe", "pipe"],
      }));

  return {
    start: (
      binding: DesktopLivePreviewSessionBinding,
      callbacks: DesktopLivePreviewStreamCallbacks,
    ): Promise<DesktopLivePreviewStreamHandle> =>
      new Promise<DesktopLivePreviewStreamHandle>((resolve, reject) => {
        const args = [
          "--window-id",
          binding.windowId,
          "--pid",
          String(binding.pid),
          "--fps",
          String(fps),
          "--max-width",
          String(maxWidth),
          "--jpeg-quality",
          String(jpegQuality),
        ];

        let child: NodeChildProcess.ChildProcess;
        try {
          child = spawnImpl(options.binaryPath, args);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }

        let settledStart = false;
        let stopRequested = false;
        let terminalEmitted = false;
        let exited = false;
        let stdoutBuffer = "";
        let stderrText = "";
        let stopPromise: Promise<void> | undefined;

        const exitWaiters = new Set<() => void>();
        const notifyExited = () => {
          exited = true;
          for (const waiter of Array.from(exitWaiters)) {
            waiter();
          }
          exitWaiters.clear();
        };

        const forceStopChild = (): Promise<void> => {
          if (stopPromise !== undefined) return stopPromise;
          stopRequested = true;
          if (exited || child.killed) {
            stopPromise = Promise.resolve();
            return stopPromise;
          }

          stopPromise = new Promise<void>((resolveStop) => {
            const finish = () => {
              clearTimeout(killTimer);
              clearTimeout(capTimer);
              resolveStop();
            };
            if (exited) {
              finish();
              return;
            }
            exitWaiters.add(finish);

            try {
              child.stdin?.write("stop\n");
              child.stdin?.end();
            } catch {
              // Ignore broken pipe if child already exited.
            }
            try {
              child.kill("SIGTERM");
            } catch {
              // Ignore if process already terminated.
            }

            const killTimer = setTimeout(() => {
              if (!exited) {
                try {
                  child.kill("SIGKILL");
                } catch {
                  // Ignore.
                }
              }
            }, stopForceKillMs);
            killTimer.unref?.();

            const capTimer = setTimeout(() => {
              exitWaiters.delete(finish);
              finish();
            }, stopForceKillMs * 2);
            capTimer.unref?.();
          });

          return stopPromise;
        };

        const handle: DesktopLivePreviewStreamHandle = {
          stop: () => forceStopChild(),
        };

        const emitError = (error: DesktopLivePreviewStreamError) => {
          if (terminalEmitted || stopRequested) return;
          terminalEmitted = true;
          callbacks.onError(error);
        };

        const startupTimer = setTimeout(() => {
          if (settledStart) return;
          settledStart = true;
          void forceStopChild();
          reject(
            new Error(
              `Timed out after ${startupTimeoutMs}ms waiting for macOS ScreenCaptureKit helper`,
            ),
          );
        }, startupTimeoutMs);
        startupTimer.unref?.();

        const handleParsedEvent = (event: ParsedHelperEvent) => {
          if (event.type === "ready") {
            if (!settledStart) {
              settledStart = true;
              clearTimeout(startupTimer);
              resolve(handle);
            }
            return;
          }

          if (event.type === "frame") {
            if (!settledStart || stopRequested || terminalEmitted) return;
            const frame: DesktopLivePreviewFrame = {
              mimeType: event.mimeType,
              dataBase64: event.dataBase64,
              width: event.width,
              height: event.height,
              ...(event.cornerRadius !== undefined ? { cornerRadius: event.cornerRadius } : {}),
              timestampMs: event.timestampMs,
              sequence: event.sequence,
            };
            callbacks.onFrame(frame);
            return;
          }

          if (event.type === "error") {
            if (!settledStart) {
              settledStart = true;
              clearTimeout(startupTimer);
              void forceStopChild();
              reject(
                new Error(
                  event.message ??
                    `macOS ScreenCaptureKit helper failed (${event.kind}, code ${String(event.code ?? "unknown")})`,
                ),
              );
              return;
            }
            emitError({
              kind: event.kind,
              ...(event.code !== undefined ? { code: event.code } : {}),
              ...(event.message !== undefined ? { message: event.message } : {}),
            });
            return;
          }

          if (event.type === "stopped" && !stopRequested && settledStart) {
            emitError({
              kind: "transport_error",
              message: event.reason ?? "stream_stopped_unexpectedly",
            });
          }
        };

        child.stdout?.on("data", (chunk: Buffer | string) => {
          if (stopRequested) return;
          stdoutBuffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
          if (stdoutBuffer.length > MAX_LINE_BUFFER_BYTES) {
            stdoutBuffer = "";
            if (!settledStart) {
              settledStart = true;
              clearTimeout(startupTimer);
              void forceStopChild();
              reject(new Error("macOS ScreenCaptureKit helper exceeded frame line buffer"));
            } else {
              emitError({
                kind: "transport_error",
                message: "macOS ScreenCaptureKit helper exceeded frame line buffer",
              });
              void forceStopChild();
            }
            return;
          }

          let newlineIndex = stdoutBuffer.indexOf("\n");
          while (newlineIndex !== -1) {
            const rawLine = stdoutBuffer.slice(0, newlineIndex);
            stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
            const parsed = parseHelperLine(rawLine);
            if (parsed !== undefined) {
              handleParsedEvent(parsed);
            }
            newlineIndex = stdoutBuffer.indexOf("\n");
          }
        });

        child.stderr?.on("data", (chunk: Buffer | string) => {
          if (stderrText.length < 4096) {
            stderrText += typeof chunk === "string" ? chunk : chunk.toString("utf8");
          }
        });

        child.on("error", (error) => {
          notifyExited();
          if (!settledStart) {
            settledStart = true;
            clearTimeout(startupTimer);
            reject(error);
            return;
          }
          emitError({
            kind: "transport_error",
            message: error.message,
          });
        });

        child.on("exit", (code, signal) => {
          // Flush any trailing unterminated NDJSON line before concluding exit.
          if (stdoutBuffer.trim().length > 0) {
            const parsed = parseHelperLine(stdoutBuffer);
            stdoutBuffer = "";
            if (parsed !== undefined) {
              handleParsedEvent(parsed);
            }
          }
          notifyExited();
          if (!settledStart) {
            settledStart = true;
            clearTimeout(startupTimer);
            const detail = stderrText.trim();
            reject(
              new Error(
                detail.length > 0
                  ? `macOS ScreenCaptureKit helper exited before ready (${String(code ?? signal)}): ${detail}`
                  : `macOS ScreenCaptureKit helper exited before ready (${String(code ?? signal)})`,
              ),
            );
            return;
          }
          if (!stopRequested && !terminalEmitted) {
            const detail = stderrText.trim();
            emitError({
              kind: "transport_error",
              ...(typeof code === "number" ? { code } : {}),
              message:
                detail.length > 0
                  ? `macOS ScreenCaptureKit helper exited (${String(code ?? signal)}): ${detail}`
                  : `macOS ScreenCaptureKit helper exited (${String(code ?? signal)})`,
            });
          }
        });
      }),
  };
}
