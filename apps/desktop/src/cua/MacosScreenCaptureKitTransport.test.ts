// oxlint-disable effecttsgo/node-builtin-import -- Unit tests use Node EventEmitter/PassThrough streams to simulate the macOS ScreenCaptureKit helper process.

import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";

import { describe, expect, it } from "vite-plus/test";

import {
  SC_STREAM_ERROR_SYSTEM_STOPPED,
  SC_STREAM_ERROR_USER_STOPPED,
  type DesktopLivePreviewFrame,
  type DesktopLivePreviewStreamError,
} from "./DesktopLivePreviewStream.ts";
import {
  createMacosScreenCaptureKitTransport,
  resolveMacosCuaLivePreviewBinaryPath,
} from "./MacosScreenCaptureKitTransport.ts";

class FakeChildProcess extends NodeEvents.EventEmitter {
  readonly stdin = new NodeStream.PassThrough();
  readonly stdout = new NodeStream.PassThrough();
  readonly stderr = new NodeStream.PassThrough();
  readonly stdinChunks: string[] = [];
  readonly signals: Array<NodeJS.Signals | number | undefined> = [];
  killed = false;

  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer | string) => {
      this.stdinChunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    });
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.signals.push(signal);
    this.killed = true;
    return true;
  }
}

describe("MacosScreenCaptureKitTransport", () => {
  it("returns undefined on non-darwin platforms", () => {
    expect(
      resolveMacosCuaLivePreviewBinaryPath({
        platform: "win32",
        isPackaged: true,
        resourcesPath: "/nonexistent",
        rootDir: "/nonexistent",
        arch: "x64",
      }),
    ).toBeUndefined();
    expect(
      resolveMacosCuaLivePreviewBinaryPath({
        platform: "linux",
        isPackaged: false,
        resourcesPath: "/nonexistent",
        rootDir: "/nonexistent",
        arch: "x64",
      }),
    ).toBeUndefined();
  });

  it("spawns the window-filtered helper, forwards frames, and maps -3817 userStopped cleanly", async () => {
    const child = new FakeChildProcess();
    let capturedArgs: ReadonlyArray<string> = [];
    const frames: DesktopLivePreviewFrame[] = [];
    const errors: DesktopLivePreviewStreamError[] = [];

    const transport = createMacosScreenCaptureKitTransport({
      binaryPath: "/fake/t3-cua-live-preview",
      fps: 5,
      maxWidth: 800,
      jpegQuality: 0.7,
      spawn: (_cmd, args) => {
        capturedArgs = args;
        return child as unknown as NodeChildProcess.ChildProcess;
      },
    });

    const startPromise = transport.start(
      { leaseId: "desktop:42:9001", pid: 42, windowId: "9001", controlGeneration: 1 },
      {
        onFrame: (frame) => frames.push(frame),
        onError: (error) => errors.push(error),
      },
    );

    expect(capturedArgs).toEqual([
      "--window-id",
      "9001",
      "--pid",
      "42",
      "--fps",
      "5",
      "--max-width",
      "800",
      "--jpeg-quality",
      "0.7",
    ]);

    child.stdout.write(
      `${JSON.stringify({ type: "ready", windowId: 9001, pid: 42, width: 640, height: 480 })}\n`,
    );
    const handle = await startPromise;

    child.stdout.write(
      `${JSON.stringify({
        type: "frame",
        mimeType: "image/jpeg",
        dataBase64: "AQID",
        width: 640,
        height: 480,
        timestampMs: 1234,
        sequence: 1,
      })}\n`,
    );
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual({
      mimeType: "image/jpeg",
      dataBase64: "AQID",
      width: 640,
      height: 480,
      timestampMs: 1234,
      sequence: 1,
    });

    child.stdout.write(
      `${JSON.stringify({
        type: "error",
        kind: "user_stopped",
        code: SC_STREAM_ERROR_USER_STOPPED,
        message: "Stream was stopped by the user",
      })}\n`,
    );
    expect(errors).toEqual([
      {
        kind: "user_stopped",
        code: SC_STREAM_ERROR_USER_STOPPED,
        message: "Stream was stopped by the user",
      },
    ]);

    const stopPromise = handle.stop();
    child.emit("exit", 0, null);
    await stopPromise;
  });

  it("maps -3821 systemStoppedStream and sends stop + SIGTERM on explicit stop()", async () => {
    const child = new FakeChildProcess();
    const errors: DesktopLivePreviewStreamError[] = [];

    const transport = createMacosScreenCaptureKitTransport({
      binaryPath: "/fake/t3-cua-live-preview",
      spawn: () => child as unknown as NodeChildProcess.ChildProcess,
    });

    const startPromise = transport.start(
      { leaseId: "desktop:7:11", pid: 7, windowId: "11", controlGeneration: 2 },
      {
        onFrame: () => {},
        onError: (error) => errors.push(error),
      },
    );

    child.stdout.write(
      `${JSON.stringify({ type: "ready", windowId: 11, pid: 7, width: 320, height: 240 })}\n`,
    );
    const handle = await startPromise;

    child.stdout.write(
      `${JSON.stringify({
        type: "error",
        kind: "system_stopped",
        code: SC_STREAM_ERROR_SYSTEM_STOPPED,
        message: "Window closed",
      })}\n`,
    );
    expect(errors).toEqual([
      {
        kind: "system_stopped",
        code: SC_STREAM_ERROR_SYSTEM_STOPPED,
        message: "Window closed",
      },
    ]);

    const stopPromise = handle.stop();
    expect(child.stdinChunks.join("")).toContain("stop\n");
    expect(child.signals).toContain("SIGTERM");
    child.emit("exit", 0, null);
    await stopPromise;
  });

  it("rejects start() cleanly when the helper exits with an error before ready", async () => {
    const child = new FakeChildProcess();
    const transport = createMacosScreenCaptureKitTransport({
      binaryPath: "/fake/t3-cua-live-preview",
      spawn: () => child as unknown as NodeChildProcess.ChildProcess,
    });

    const startPromise = transport.start(
      { leaseId: "desktop:9:99", pid: 9, windowId: "99", controlGeneration: 1 },
      {
        onFrame: () => {},
        onError: () => {},
      },
    );

    child.stdout.write(
      `${JSON.stringify({
        type: "error",
        kind: "transport_error",
        code: 404,
        message: "Target window not found",
      })}\n`,
    );
    child.emit("exit", 1, null);

    await expect(startPromise).rejects.toThrow("Target window not found");
  });
});
