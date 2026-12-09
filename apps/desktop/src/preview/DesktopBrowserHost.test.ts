// @effect-diagnostics nodeBuiltinImport:off - Stands in for an Electron debugger.
import { describe, expect, it, vi } from "@effect/vitest";
import {
  DesktopBrowserEvent,
  type DesktopBrowserEvent as DesktopBrowserEventType,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeEvents from "node:events";

import * as DesktopBrowserHost from "./DesktopBrowserHost.ts";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(DesktopBrowserEvent));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeCdpReply = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ id: Schema.Number })),
);
const decodeScreenshotReply = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.Number, result: Schema.Struct({ data: Schema.String }) }),
  ),
);
const key = { threadId: "thread-1", tabId: "tab-1" };

/** A tab's webContents and debugger, with the debugger's commands left pending until released. */
const makeDebuggee = (options?: { readonly answer?: (method: string) => unknown }) => {
  const emitter = new NodeEvents.EventEmitter();
  const pending: Array<() => void> = [];
  const debuggee = Object.assign(emitter, {
    sendCommand: (method: string) =>
      new Promise((resolve) => {
        if (method === "Target.getTargetInfo") {
          resolve({ targetInfo: { targetId: "GUEST" } });
          return;
        }
        const immediate = options?.answer?.(method);
        if (immediate !== undefined) {
          resolve(immediate);
          return;
        }
        pending.push(() => resolve({ method }));
      }),
  });
  const webContents = {
    getURL: () => "http://localhost/",
    getTitle: () => "Page",
    getUserAgent: () => "Electron",
  };
  return {
    tab: {
      webContents: webContents as unknown as Electron.WebContents,
      debugger: debuggee as unknown as Electron.Debugger,
    },
    emit: (method: string, params: unknown) => emitter.emit("message", {}, method, params, ""),
    release: () => pending.splice(0).forEach((resolve) => resolve()),
  };
};

/** Reads `count` events from one backend's subscription. */
const takeEvents = (host: DesktopBrowserHost.DesktopBrowserHost["Service"], count: number) =>
  host.events.pipe(
    Stream.take(count),
    Stream.runCollect,
    Effect.map((lines) => lines.map((line) => decodeEvent(new TextDecoder().decode(line)))),
  );

describe("DesktopBrowserHost", () => {
  it.effect("announces tabs already attached to a backend that starts later", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      host.attach(key, makeDebuggee().tab);
      // A restarted backend subscribes after the attach and still hears it.
      expect(yield* takeEvents(host, 1)).toEqual([{ type: "attached", ...key }]);
      expect(yield* takeEvents(host, 1)).toEqual([{ type: "attached", ...key }]);
    }),
  );

  it.effect("drops replies from a relay the server released", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const reader = yield* takeEvents(host, 2).pipe(Effect.forkScoped);
      // Wait until the reader has received the announcement.
      yield* Effect.yieldNow;
      const command = (id: number, method: string) =>
        host.handleCommandLine(
          encodeJson({
            type: "cdp",
            ...key,
            message: encodeJson({ id, method, sessionId: "t3-preview-page" }),
          }),
        );
      yield* command(1, "Page.captureScreenshot");
      yield* host.handleCommandLine(encodeJson({ type: "release", ...key }));
      yield* command(2, "DOM.enable");
      debuggee.release();
      yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
      const [, reply] = yield* Fiber.join(reader);
      // Only the new connection's reply arrives; the old one's id could collide.
      expect(reply).toMatchObject({ type: "cdp" });
      expect(decodeCdpReply((reply as { message: string }).message).id).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("saves a server tab's download under its CDP guid where the server asked", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee();
      host.attach(key, debuggee.tab);
      const paths: Array<string> = [];
      const item = {
        setSavePath: (path: string) => void paths.push(path),
      } as unknown as Electron.DownloadItem;
      // Before the server sets a directory, Electron keeps its own handling.
      expect(host.placeDownload(debuggee.tab.webContents, item)).toBe(false);
      yield* host.handleCommandLine(
        encodeJson({
          type: "cdp",
          ...key,
          message: encodeJson({
            id: 1,
            method: "Browser.setDownloadBehavior",
            params: { behavior: "allowAndName", downloadPath: "/srv/downloads" },
          }),
        }),
      );
      debuggee.emit("Browser.downloadWillBegin", { guid: "guid-1", suggestedFilename: "r.csv" });
      expect(host.placeDownload(debuggee.tab.webContents, item)).toBe(true);
      expect(paths).toEqual(["/srv/downloads/guid-1"]);
    }),
  );
  it.effect("detaches only the tab whose CDP event is too large to relay", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const tabs = [makeDebuggee(), makeDebuggee()];
      const firstTabSend = vi.spyOn(tabs[0]!.tab.debugger, "sendCommand");
      const keys = [key, { threadId: "thread-2", tabId: "tab-2" }];
      const events = yield* Queue.unbounded<DesktopBrowserEventType>();
      yield* host.events.pipe(
        Stream.runForEach((line) =>
          Queue.offer(events, decodeEvent(new TextDecoder().decode(line))).pipe(Effect.asVoid),
        ),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      for (const [index, tabKey] of keys.entries()) {
        host.attach(tabKey, tabs[index]!.tab);
        expect(yield* Queue.take(events)).toEqual({ type: "attached", ...tabKey });
        yield* host.handleCommandLine(
          encodeJson({
            type: "cdp",
            ...tabKey,
            message: encodeJson({ id: 1, method: "Target.setAutoAttach", params: {} }),
          }),
        );
        yield* Queue.takeN(events, 2);
      }

      tabs[0]!.emit("Runtime.consoleAPICalled", {
        args: Array(2048).fill("x".repeat(40 * 1024)),
      });
      tabs[1]!.emit("Page.loadEventFired", { timestamp: 1 });
      const [detached, next] = yield* Queue.takeN(events, 2);

      expect(detached).toEqual({ type: "detached", ...key });
      expect(next).toMatchObject({ type: "cdp", ...keys[1] });
      expect(firstTabSend).toHaveBeenCalledWith("Target.setAutoAttach", {
        autoAttach: false,
        waitForDebuggerOnStart: false,
        flatten: true,
      });
      if (next?.type !== "cdp") throw new Error("expected a CDP event");
      expect(JSON.parse(next.message)).toMatchObject({
        method: "Page.loadEventFired",
      });
    }).pipe(Effect.scoped),
  );

  it.effect("flattens PNG screenshots onto white and leaves JPEG ones alone", () =>
    Effect.gen(function* () {
      const host = yield* DesktopBrowserHost.make;
      const debuggee = makeDebuggee({
        answer: (method) =>
          method === "Page.captureScreenshot" ? { data: "captured" } : undefined,
      });
      host.attach(key, { ...debuggee.tab, flattenScreenshot: (data) => `flattened ${data}` });
      const reader = yield* host.events.pipe(
        Stream.map((line) => decodeEvent(new TextDecoder().decode(line))),
        Stream.filter((event) => event.type === "cdp"),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );

      yield* Effect.yieldNow;
      const screenshot = (id: number, params: Record<string, unknown>) =>
        host.handleCommandLine(
          encodeJson({
            type: "cdp",
            ...key,
            message: encodeJson({
              id,
              method: "Page.captureScreenshot",
              params,
              sessionId: "t3-preview-page",
            }),
          }),
        );
      yield* screenshot(1, { format: "png" });
      yield* screenshot(2, {});
      yield* screenshot(3, { format: "jpeg", quality: 80 });
      const replies = (yield* Fiber.join(reader)).map((event) =>
        decodeScreenshotReply((event as { message: string }).message),
      );

      expect(replies).toEqual([
        { id: 1, result: { data: "flattened captured" } },
        { id: 2, result: { data: "flattened captured" } },
        { id: 3, result: { data: "captured" } },
      ]);
    }).pipe(Effect.scoped),
  );
});
