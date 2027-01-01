// oxlint-disable effecttsgo/node-builtin-import -- Runs a fake helper process from a temp directory.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMacosWindowWatch, type DesktopCuaWindowFrame } from "./DesktopCuaWindowWatch.ts";

const TARGET = { pid: 42, windowId: "7" };
const LOOK = { borderColor: "rgba(1, 2, 3, 1)", glowColor: "rgba(4, 5, 6, 1)" };

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("createMacosWindowWatch", () => {
  let dir: string;

  beforeEach(() => {
    dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desktop-cua-watch-"));
  });

  afterEach(() => {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });

  function start(script: string) {
    const helper = NodePath.join(dir, "helper");
    NodeFS.writeFileSync(helper, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const frames: Array<DesktopCuaWindowFrame | undefined> = [];
    const fallbackStop = vi.fn();
    const fallback = vi.fn(() => ({ stop: fallbackStop }));
    const handle = createMacosWindowWatch(helper, fallback)(TARGET, (frame) => frames.push(frame));
    return { handle, frames, fallback, fallbackStop };
  }

  const window = (x: number) =>
    JSON.stringify({
      type: "window",
      x,
      y: 2,
      width: 3,
      height: 4,
      onScreen: true,
      active: false,
    });

  it("lets the helper draw, then hands over to the fallback when the helper dies", async () => {
    const looks = NodePath.join(dir, "looks");
    const { handle, frames, fallback, fallbackStop } = start(
      `echo '${window(1)}'; read look; echo "$1 $2 $look" > '${looks}'; exit 1`,
    );

    expect(handle.draw?.(LOOK)).toBe(true);
    await vi.waitFor(() => expect(fallback).toHaveBeenCalledTimes(1));
    expect(NodeFS.readFileSync(looks, "utf8")).toBe(`--outline-window 7 ${JSON.stringify(LOOK)}\n`);
    expect(frames).toEqual([
      { bounds: { x: 1, y: 2, width: 3, height: 4 }, onScreen: true, active: false },
    ]);
    expect(handle.draw?.(LOOK)).toBe(false);

    handle.stop();
    expect(fallbackStop).toHaveBeenCalledTimes(1);
  });

  it("falls back when the helper cannot start", async () => {
    const fallback = vi.fn(() => ({ stop: () => undefined }));
    const handle = createMacosWindowWatch(NodePath.join(dir, "missing"), fallback)(
      TARGET,
      () => undefined,
    );
    handle.draw?.(LOOK);
    await vi.waitFor(() => expect(fallback).toHaveBeenCalledTimes(1));
    expect(handle.draw?.(LOOK)).toBe(false);
  });

  it("reports a closed window without falling back", async () => {
    const { handle, frames, fallback } = start(`echo '${window(1)}'; echo '{"type":"gone"}'`);
    // It stops drawing once the helper has exited, which is when it would have fallen back.
    await vi.waitFor(() => expect(handle.draw?.(LOOK)).toBe(false));
    await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
    expect(frames.at(-1)).toBeUndefined();
    expect(fallback).not.toHaveBeenCalled();
  });
});
