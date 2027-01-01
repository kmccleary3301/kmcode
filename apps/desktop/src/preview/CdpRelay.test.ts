import { describe, expect, it, vi } from "vite-plus/test";

import {
  createCdpRelayConnection,
  type CdpRelayConnection,
  type CdpRelayTarget,
} from "./CdpRelay.ts";

const makeTarget = (
  send: CdpRelayTarget["send"],
  setDownloadDirectory: CdpRelayTarget["setDownloadDirectory"] = () => {},
  ackScreencastFrame: CdpRelayTarget["ackScreencastFrame"] = () => {},
): CdpRelayTarget => ({
  send,
  targetId: async () => "GUEST-TARGET",
  url: () => "http://localhost:4719/",
  title: () => "Fixture",
  userAgent: () => "Electron",
  setDownloadDirectory,
  receivesScreencast: () => true,
  ackScreencastFrame,
});

const makeRelay = (target: CdpRelayTarget, write: (raw: string) => void) =>
  createCdpRelayConnection(target, write, () => {});

// Each relay reply resolves after a few microtasks; one macrotask lets them all land.
// oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a zero-delay macrotask boundary, not a wait for time
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("CDP relay", () => {
  it("announces only the tab's page, under its real target id", async () => {
    const written: Array<Record<string, unknown>> = [];
    const relay = makeRelay(makeTarget(vi.fn()), (raw) => written.push(JSON.parse(raw)));
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    relay.receive(JSON.stringify({ id: 2, method: "Target.createTarget", params: {} }));
    await settle();
    const attach = written.findIndex((message) => message["id"] === 1);
    expect(written.slice(attach, attach + 2)).toEqual([
      { id: 1, result: {} },
      {
        method: "Target.attachedToTarget",
        params: expect.objectContaining({
          sessionId: "t3-preview-page",
          targetInfo: expect.objectContaining({ targetId: "GUEST-TARGET", type: "page" }),
        }),
      },
    ]);
    expect(written).toContainEqual({
      id: 2,
      error: expect.objectContaining({ message: expect.stringContaining("createTarget") }),
    });
  });

  it("forwards page commands to the tab and lets a slow one finish last", async () => {
    const pending: Array<() => void> = [];
    const send = vi.fn(
      (method: string) =>
        new Promise<unknown>((resolve) => pending.push(() => resolve({ method }))),
    );
    const written: Array<Record<string, unknown>> = [];
    const relay = makeRelay(makeTarget(send), (raw) => written.push(JSON.parse(raw)));
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    await settle();
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "iframe-session",
        targetInfo: { targetId: "IFRAME-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );
    written.length = 0;

    relay.receive(
      JSON.stringify({ id: 5, method: "Page.captureScreenshot", sessionId: "t3-preview-page" }),
    );
    relay.receive(JSON.stringify({ id: 6, method: "DOM.enable", sessionId: "iframe-session" }));
    pending[1]!();
    await settle();
    expect(written).toEqual([
      { id: 6, result: { method: "DOM.enable" }, sessionId: "iframe-session" },
    ]);
    pending[0]!();
    await settle();
    expect(send).toHaveBeenNthCalledWith(1, "Page.captureScreenshot", {}, undefined, undefined);
    expect(send).toHaveBeenNthCalledWith(2, "DOM.enable", {}, "iframe-session", undefined);
    expect(written.at(-1)).toEqual({
      id: 5,
      result: { method: "Page.captureScreenshot" },
      sessionId: "t3-preview-page",
    });
  });

  it("resumes paused child frames, so cross-site iframes run", async () => {
    const send = vi.fn(async () => ({}));
    const relay = makeRelay(makeTarget(send), () => {});
    relay.receive(JSON.stringify({ id: 0, method: "Target.setAutoAttach", params: {} }));
    await settle();
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "iframe-session",
        targetInfo: { targetId: "IFRAME-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: true,
      },
      "",
    );
    relay.receive(
      JSON.stringify({
        id: 1,
        method: "Runtime.runIfWaitingForDebugger",
        sessionId: "t3-preview-page",
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 2,
        method: "Runtime.runIfWaitingForDebugger",
        sessionId: "iframe-session",
      }),
    );
    await settle();
    expect(send.mock.calls).toEqual([
      ["Runtime.runIfWaitingForDebugger", {}, "iframe-session", undefined],
    ]);
  });

  it("routes tab events to the page session once the page is announced", async () => {
    const written: Array<Record<string, unknown>> = [];
    const relay = makeRelay(makeTarget(vi.fn()), (raw) => written.push(JSON.parse(raw)));
    relay.event("Page.loadEventFired", {}, undefined);
    expect(written).toEqual([]);
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    await settle();
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "iframe-session",
        targetInfo: { targetId: "IFRAME-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.event("Page.loadEventFired", { timestamp: 1 }, "");
    relay.event("Runtime.consoleAPICalled", {}, "iframe-session");
    relay.event("Runtime.consoleAPICalled", {}, "unowned-session");
    expect(written.slice(-2)).toEqual([
      { method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "t3-preview-page" },
      { method: "Runtime.consoleAPICalled", params: {}, sessionId: "iframe-session" },
    ]);
  });

  it("delivers page events after the frame-tree snapshot only once Playwright has its reply", async () => {
    let answerFrameTree = () => {};
    let relay: CdpRelayConnection | undefined;
    const send = vi.fn<CdpRelayTarget["send"]>((method, _params, _sessionId, _owner, received) => {
      if (method !== "Page.getFrameTree") return Promise.resolve({ method });
      return new Promise((resolve) => {
        answerFrameTree = () => {
          received?.();
          relay!.event("Page.frameNavigated", { frame: { id: "F" } }, "");
          resolve({ frameTree: { frame: { id: "F" } } });
        };
      });
    });
    const written: Array<Record<string, unknown>> = [];
    relay = makeRelay(makeTarget(send), (raw) => written.push(JSON.parse(raw)));
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    await settle();
    const page = (id: number, method: string) =>
      relay!.receive(JSON.stringify({ id, method, sessionId: "t3-preview-page" }));
    page(2, "Page.getFrameTree");
    page(3, "Runtime.enable");
    page(4, "Inspector.enable");
    await settle();
    // Crash detection stays live; other page commands wait for the snapshot reply.
    expect(send.mock.calls.map(([method]) => method)).toEqual([
      "Page.getFrameTree",
      "Inspector.enable",
    ]);
    written.length = 0;
    answerFrameTree();
    await settle();
    expect(written.slice(0, 2)).toEqual([
      { id: 2, result: { frameTree: { frame: { id: "F" } } }, sessionId: "t3-preview-page" },
      {
        method: "Page.frameNavigated",
        params: { frame: { id: "F" } },
        sessionId: "t3-preview-page",
      },
    ]);
    expect(send.mock.calls.map(([method]) => method)).toContain("Runtime.enable");
  });
});

describe("CDP relay extra sessions", () => {
  it("gives a second page session the page's commands and events", async () => {
    const send = vi.fn<CdpRelayTarget["send"]>(async () => ({}));
    const written: Array<Record<string, unknown>> = [];
    const nativeAcks: Array<number> = [];
    const relay = makeRelay(
      makeTarget(send, undefined, (frameId) => nativeAcks.push(frameId)),
      (raw) => written.push(JSON.parse(raw)),
    );
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    relay.receive(JSON.stringify({ id: 2, method: "Target.attachToBrowserTarget" }));
    await settle();
    const browserSession = (written.find((m) => m["id"] === 2)!["result"] as { sessionId: string })
      .sessionId;
    relay.receive(
      JSON.stringify({
        id: 3,
        method: "Target.attachToTarget",
        params: { targetId: "GUEST-TARGET", flatten: true },
        sessionId: browserSession,
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 4,
        method: "Target.attachToTarget",
        params: { targetId: "SOMETHING-ELSE" },
        sessionId: browserSession,
      }),
    );
    await settle();
    const extra = (written.find((m) => m["id"] === 3)!["result"] as { sessionId: string })
      .sessionId;
    expect(written.find((m) => m["id"] === 4)).toHaveProperty("error");
    relay.receive(JSON.stringify({ id: 5, method: "Page.startScreencast", sessionId: extra }));
    await settle();
    expect(send).toHaveBeenLastCalledWith("Page.startScreencast", {}, undefined, extra);
    written.length = 0;
    const frame = (frameId: number) =>
      relay.event("Page.screencastFrame", { data: "x", sessionId: frameId }, undefined);
    const ack = (sessionId: string, frameId: number) =>
      relay.receive(
        JSON.stringify({
          id: 6,
          method: "Page.screencastFrameAck",
          params: { sessionId: frameId },
          sessionId,
        }),
      );
    const delivered = () => {
      const frames = written
        .filter((m) => m["method"])
        .map((m) => [m["sessionId"], (m["params"] as { sessionId?: number }).sessionId]);
      written.length = 0;
      return frames;
    };
    frame(1);
    expect(delivered()).toEqual([
      ["t3-preview-page", 1],
      [extra, 1],
    ]);
    // A session that has not acknowledged its frame gets only the newest one, on its ack.
    for (let i = 2; i < 100; i++) frame(i);
    expect(delivered()).toEqual([]);
    // Frames every session is busy for stay unacknowledged, so Chromium pauses at its in-flight limit.
    expect(nativeAcks).toEqual([1]);
    ack(extra, 1);
    await settle();
    expect(delivered()).toEqual([[extra, 99]]);
    // Each consumer ack lets Chromium send one more frame.
    expect(nativeAcks).toEqual([1, 2]);
    ack(extra, 99);
    await settle();
    expect(delivered()).toEqual([]);
    expect(nativeAcks).toEqual([1, 2, 3]);
    frame(100);
    expect(delivered()).toEqual([[extra, 100]]);
    ack(extra, 99);
    await settle();
    frame(101);
    expect(delivered()).toEqual([]);
    expect(send.mock.calls.some(([method]) => method === "Page.screencastFrameAck")).toBe(false);
    // A restart keeps the unacknowledged frame's slot until its own acknowledgement.
    relay.receive(JSON.stringify({ id: 7, method: "Page.stopScreencast", sessionId: extra }));
    relay.receive(JSON.stringify({ id: 8, method: "Page.startScreencast", sessionId: extra }));
    await settle();
    delivered();
    frame(102);
    expect(delivered()).toEqual([]);
    ack(extra, 100);
    await settle();
    expect(delivered()).toEqual([[extra, 102]]);
    // Other events still reach a session while its frame is unacknowledged.
    relay.event("Page.loadEventFired", { timestamp: 1 }, undefined);
    expect(delivered().map(([session]) => session)).toEqual(["t3-preview-page", extra]);
  });
});

describe("CDP relay downloads", () => {
  it("captures preview downloads without changing the default browser context", async () => {
    const send = vi.fn(async () => ({}));
    const directories: Array<string | null> = [];
    const written: Array<Record<string, unknown>> = [];
    const relay = makeRelay(
      makeTarget(send, (directory) => directories.push(directory)),
      (raw) => written.push(JSON.parse(raw)),
    );
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    relay.receive(
      JSON.stringify({
        id: 2,
        method: "Browser.setDownloadBehavior",
        params: {
          behavior: "allowAndName",
          browserContextId: "t3-preview",
          downloadPath: "/srv/artifacts",
          eventsEnabled: true,
        },
      }),
    );
    await settle();
    expect(directories).toEqual(["/srv/artifacts"]);
    expect(send.mock.calls).toEqual([
      ["Page.setDownloadBehavior", { behavior: "default" }, undefined],
    ]);
    written.length = 0;
    relay.event("Page.downloadWillBegin", { guid: "g1", suggestedFilename: "r.csv" }, "");
    relay.event("Page.downloadProgress", { guid: "g1", state: "completed" }, "");
    expect(written).toEqual([
      { method: "Browser.downloadWillBegin", params: { guid: "g1", suggestedFilename: "r.csv" } },
      { method: "Browser.downloadProgress", params: { guid: "g1", state: "completed" } },
    ]);
  });
});

describe("CDP relay payload budget", () => {
  // 2,048 references to one 40 KiB string: about 80 MiB once serialized, little memory here.
  const oversized = Array(2048).fill("x".repeat(40 * 1024));

  it("fails only an oversized reply and still returns a large screenshot", async () => {
    const screenshot = "A".repeat(16 * 1024 * 1024);
    const send = vi.fn(async (method: string) =>
      method === "DOM.getDocument" ? { nodes: oversized } : { data: screenshot },
    );
    const written: Array<Record<string, unknown>> = [];
    const relay = makeRelay(makeTarget(send), (raw) => written.push(JSON.parse(raw)));
    relay.receive(
      JSON.stringify({ id: 1, method: "DOM.getDocument", sessionId: "t3-preview-page" }),
    );
    relay.receive(
      JSON.stringify({ id: 2, method: "Page.captureScreenshot", sessionId: "t3-preview-page" }),
    );
    await settle();

    const replies = written.map(({ id, error, result }) => ({
      id,
      error,
      size: (result as { data?: string } | undefined)?.data?.length,
    }));
    expect(replies).toEqual([
      { id: 1, error: { code: -32000, message: "CDP payload too large" }, size: undefined },
      { id: 2, error: undefined, size: screenshot.length },
    ]);
  });

  it.each([{ args: oversized }])(
    "closes instead of dropping an oversized event (%#)",
    async ({ args }) => {
      const written: Array<Record<string, unknown>> = [];
      const close = vi.fn();
      const relay = createCdpRelayConnection(
        makeTarget(vi.fn()),
        (raw) => written.push(JSON.parse(raw)),
        close,
      );
      relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
      await settle();
      written.length = 0;

      relay.event("Runtime.consoleAPICalled", { args }, "");
      relay.event("Page.loadEventFired", { timestamp: 1 }, "");

      relay.receive(JSON.stringify({ id: 2, method: "Target.setAutoAttach" }));
      expect(close).toHaveBeenCalledOnce();
      expect(written.map((message) => message["method"])).toEqual([]);
    },
  );
});

describe("CDP relay reconnects", () => {
  it("reports the page's default execution context to every connection", async () => {
    // Electron keeps one debugger attached, so Runtime stays enabled after a client drops,
    // and the native Runtime.enable announces contexts again only after Runtime.disable.
    let runtimeEnabled = false;
    let current: CdpRelayConnection | undefined;
    const context = {
      context: { id: 1, origin: "null", name: "", auxData: { isDefault: true, frameId: "F" } },
    };
    const send = vi.fn(async (method: string) => {
      if (method === "Runtime.disable") runtimeEnabled = false;
      if (method === "Runtime.enable" && !runtimeEnabled) {
        runtimeEnabled = true;
        current!.event("Runtime.executionContextCreated", context, "");
      }
      return {};
    });
    const connect = async () => {
      const written: Array<Record<string, unknown>> = [];
      current = makeRelay(makeTarget(send), (raw) => written.push(JSON.parse(raw)));
      current.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
      await settle();
      current.receive(
        JSON.stringify({ id: 2, method: "Runtime.enable", sessionId: "t3-preview-page" }),
      );
      await settle();
      return written.filter((m) => m["method"] === "Runtime.executionContextCreated");
    };
    const expected = [
      {
        method: "Runtime.executionContextCreated",
        params: context,
        sessionId: "t3-preview-page",
      },
    ];
    expect(await connect()).toEqual(expected);
    expect(await connect()).toEqual(expected);
  });

  it("skips Network and Runtime events for extra page sessions that never enabled those domains", async () => {
    const written: Array<Record<string, unknown>> = [];
    const send = vi.fn(async () => ({}));
    const relay = makeRelay(makeTarget(send), (raw) => written.push(JSON.parse(raw)));
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    relay.receive(
      JSON.stringify({
        id: 2,
        method: "Target.attachToTarget",
        params: { targetId: "GUEST-TARGET" },
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 3,
        method: "Target.attachToTarget",
        params: { targetId: "GUEST-TARGET" },
      }),
    );
    await settle();
    const extraA = written.find((m) => m["id"] === 2)?.["result"] as { sessionId: string };
    const extraB = written.find((m) => m["id"] === 3)?.["result"] as { sessionId: string };
    relay.receive(JSON.stringify({ id: 4, method: "Network.enable", sessionId: extraA.sessionId }));
    await settle();
    written.length = 0;

    relay.event("Network.requestWillBeSent", { requestId: "r1" }, "");
    relay.event("Runtime.consoleAPICalled", { args: [] }, "");
    relay.event("Page.loadEventFired", { timestamp: 1 }, "");

    const bySession = (method: string) =>
      written.filter((m) => m["method"] === method).map((m) => m["sessionId"]);
    expect(bySession("Network.requestWillBeSent")).toEqual(["t3-preview-page", extraA.sessionId]);
    expect(bySession("Runtime.consoleAPICalled")).toEqual(["t3-preview-page"]);
    expect(bySession("Page.loadEventFired")).toEqual([
      "t3-preview-page",
      extraA.sessionId,
      extraB.sessionId,
    ]);
  });

  it("sends a binding's calls only to the page sessions that added it", async () => {
    const written: Array<Record<string, unknown>> = [];
    const send = vi.fn(async () => ({}));
    const relay = makeRelay(makeTarget(send), (raw) => written.push(JSON.parse(raw)));
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    relay.receive(
      JSON.stringify({
        id: 2,
        method: "Target.attachToTarget",
        params: { targetId: "GUEST-TARGET" },
      }),
    );
    await settle();
    const extra = written.find((m) => m["id"] === 2)?.["result"] as { sessionId: string };
    const addBinding = (id: number, name: string, sessionId: string) =>
      relay.receive(
        JSON.stringify({ id, method: "Runtime.addBinding", params: { name }, sessionId }),
      );
    addBinding(3, "pageBinding", "t3-preview-page");
    addBinding(4, "extraBinding", extra.sessionId);
    await settle();
    written.length = 0;

    relay.event("Runtime.bindingCalled", { name: "extraBinding", payload: "" }, "");
    relay.event("Runtime.bindingCalled", { name: "pageBinding", payload: "" }, "");
    relay.event("Runtime.bindingCalled", { name: "unknown", payload: "" }, "");

    expect(written.map((m) => [(m["params"] as { name: string }).name, m["sessionId"]])).toEqual([
      ["extraBinding", extra.sessionId],
      ["pageBinding", "t3-preview-page"],
    ]);
  });
});

describe("CDP relay OOPIF scoping & lifecycle", () => {
  const EXPECTED_FILTER = [
    { type: "iframe", exclude: false },
    { type: "worker", exclude: false },
    { exclude: true },
  ];

  const setupRelay = async (
    send: CdpRelayTarget["send"] = vi.fn(async () => ({})),
    hooks: Partial<CdpRelayTarget> = {},
  ) => {
    const written: Array<Record<string, unknown>> = [];
    const relay = makeRelay({ ...makeTarget(send), ...hooks }, (raw) =>
      written.push(JSON.parse(raw)),
    );
    relay.receive(JSON.stringify({ id: 1, method: "Target.setAutoAttach", params: {} }));
    relay.receive(JSON.stringify({ id: 2, method: "Target.attachToBrowserTarget" }));
    await settle();
    const browserSession = (written.find((m) => m["id"] === 2)!["result"] as { sessionId: string })
      .sessionId;
    written.length = 0;
    return { relay, written, browserSession, send };
  };

  it("injects the scoped filter and resets Target.setAutoAttach once per connection", async () => {
    const send = vi.fn<CdpRelayTarget["send"]>(async () => ({}));
    const { relay, written, browserSession } = await setupRelay(send);

    relay.receive(
      JSON.stringify({
        id: 10,
        method: "Target.setAutoAttach",
        params: {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: false,
          filter: [{ type: "page", exclude: false }],
        },
        sessionId: "t3-preview-page",
      }),
    );
    await settle();

    // Second enable on the same connection must not repeat the autoAttach: false reset.
    relay.receive(
      JSON.stringify({
        id: 11,
        method: "Target.setAutoAttach",
        params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
        sessionId: "t3-preview-page",
      }),
    );
    await settle();

    // Auto-attached child iframe also gets the scoped filter without resetting root autoAttach.
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-OOPIF-1",
        targetInfo: { targetId: "OOPIF-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.receive(
      JSON.stringify({
        id: 12,
        method: "Target.setAutoAttach",
        params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: false },
        sessionId: "AUTO-OOPIF-1",
      }),
    );
    await settle();

    expect(send.mock.calls).toEqual([
      [
        "Target.setAutoAttach",
        { autoAttach: false, waitForDebuggerOnStart: false, flatten: true },
        undefined,
      ],
      [
        "Target.setAutoAttach",
        {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: true,
          filter: EXPECTED_FILTER,
        },
        undefined,
      ],
      [
        "Target.setAutoAttach",
        {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: true,
          filter: EXPECTED_FILTER,
        },
        undefined,
      ],
      [
        "Target.setAutoAttach",
        {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: true,
          filter: EXPECTED_FILTER,
        },
        "AUTO-OOPIF-1",
      ],
    ]);

    // Extra page sessions cannot toggle autoAttach.
    relay.receive(
      JSON.stringify({
        id: 13,
        method: "Target.attachToTarget",
        params: { targetId: "GUEST-TARGET" },
        sessionId: browserSession,
      }),
    );
    await settle();
    const extraPage = (written.find((m) => m["id"] === 13)!["result"] as { sessionId: string })
      .sessionId;
    relay.receive(
      JSON.stringify({
        id: 14,
        method: "Target.setAutoAttach",
        params: { autoAttach: true, flatten: true },
        sessionId: extraPage,
      }),
    );
    await settle();
    expect(written.find((m) => m["id"] === 14)).toHaveProperty("error");
  });

  it("enforces the ownership predicate on Target.attachedToTarget and auto-detaches disallowed targets", async () => {
    const send = vi.fn<CdpRelayTarget["send"]>(async () => ({}));
    const { relay, written, browserSession } = await setupRelay(send);

    // Open an extra viewer page session to confirm child attaches never broadcast to it.
    relay.receive(
      JSON.stringify({
        id: 10,
        method: "Target.attachToTarget",
        params: { targetId: "GUEST-TARGET" },
        sessionId: browserSession,
      }),
    );
    await settle();
    written.length = 0;

    // 1. Direct owned iframe -> routes strictly to t3-preview-page.
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-OOPIF-1",
        targetInfo: { targetId: "OOPIF-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: true,
      },
      "",
    );
    // 2. Nested owned iframe under AUTO-OOPIF-1 (parentFrameId is a local child frame; parentId is OOPIF-1).
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-OOPIF-2",
        targetInfo: {
          targetId: "OOPIF-2",
          type: "iframe",
          parentId: "OOPIF-1",
          parentFrameId: "LOCAL-CHILD-IN-OOPIF-1",
        },
        waitingForDebugger: true,
      },
      "AUTO-OOPIF-1",
    );
    // 3. Dedicated worker (parentId omitted) -> allowed in autoSessions, never in ownedIframeTargets.
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-WORKER-1",
        targetInfo: { targetId: "WORKER-1", type: "worker" },
        waitingForDebugger: false,
      },
      "",
    );

    expect(
      written.map((m) => [
        m["method"],
        m["sessionId"],
        (m["params"] as { sessionId?: string }).sessionId,
      ]),
    ).toEqual([
      ["Target.attachedToTarget", "t3-preview-page", "AUTO-OOPIF-1"],
      ["Target.attachedToTarget", "AUTO-OOPIF-1", "AUTO-OOPIF-2"],
      ["Target.attachedToTarget", "t3-preview-page", "AUTO-WORKER-1"],
    ]);
    written.length = 0;

    // Disallowed targets must be rejected, auto-resumed if paused, auto-detached, and never emitted.
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "BAD-SW",
        targetInfo: { targetId: "SW-1", type: "service_worker" },
        waitingForDebugger: true,
      },
      "",
    );
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "BAD-PAGE",
        targetInfo: { targetId: "SIBLING-TAB", type: "page" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "BAD-WEBVIEW",
        targetInfo: { targetId: "HOST-WEBVIEW", type: "webview" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "BAD-SIBLING-IFRAME",
        targetInfo: { targetId: "SIBLING-OOPIF", type: "iframe", parentId: "SIBLING-TAB" },
        waitingForDebugger: true,
      },
      "",
    );
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "BAD-OUTER",
        targetInfo: { targetId: "OOPIF-3", type: "iframe", parentId: "OOPIF-1" },
        waitingForDebugger: false,
      },
      "UNKNOWN-OUTER",
    );

    // Subsequent detach events for internally auto-detached sessions are swallowed.
    relay.event("Target.detachedFromTarget", { sessionId: "BAD-SW" }, "");
    relay.event("Target.detachedFromTarget", { sessionId: "BAD-SIBLING-IFRAME" }, "");

    expect(written).toEqual([]);
    expect(send.mock.calls).toEqual([
      ["Runtime.runIfWaitingForDebugger", {}, "BAD-SW"],
      ["Target.detachFromTarget", { sessionId: "BAD-SW" }, undefined],
      ["Target.detachFromTarget", { sessionId: "BAD-PAGE" }, undefined],
      ["Target.detachFromTarget", { sessionId: "BAD-WEBVIEW" }, undefined],
      ["Runtime.runIfWaitingForDebugger", {}, "BAD-SIBLING-IFRAME"],
      ["Target.detachFromTarget", { sessionId: "BAD-SIBLING-IFRAME" }, undefined],
      ["Target.detachFromTarget", { sessionId: "BAD-OUTER" }, "UNKNOWN-OUTER"],
    ]);

    // Worker targetIds are never attachable via Target.attachToTarget.
    relay.receive(
      JSON.stringify({
        id: 20,
        method: "Target.attachToTarget",
        params: { targetId: "WORKER-1", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();
    expect(written.find((m) => m["id"] === 20)).toHaveProperty("error");
  });

  it("scopes manual Target.attachToTarget to owned direct/nested iframes and routes event-before-reply to browserSession", async () => {
    const autoAttached: Array<[string, string]> = [];
    const manualAttached: Array<string> = [];
    let relay!: CdpRelayConnection;
    let manualSeq = 0;
    const send = vi.fn<CdpRelayTarget["send"]>(async (method, params) => {
      if (method === "Target.attachToTarget") {
        const sessionId = `MANUAL-${++manualSeq}`;
        const targetId = params["targetId"] as string;
        // Real Electron emits Target.attachedToTarget with outer "" BEFORE the command promise resolves.
        relay.event(
          "Target.attachedToTarget",
          {
            sessionId,
            targetInfo: { targetId, type: "iframe", parentId: "GUEST-TARGET" },
            waitingForDebugger: false,
          },
          "",
        );
        return { sessionId };
      }
      return {};
    });

    const setup = await setupRelay(send, {
      autoFrameAttached: (targetId, sessionId) => autoAttached.push([targetId, sessionId]),
      manualFrameAttached: (sessionId) => manualAttached.push(sessionId),
    });
    relay = setup.relay;
    const { written, browserSession } = setup;

    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-1",
        targetInfo: { targetId: "OOPIF-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-2",
        targetInfo: { targetId: "OOPIF-2", type: "iframe", parentId: "OOPIF-1" },
        waitingForDebugger: false,
      },
      "AUTO-1",
    );
    written.length = 0;

    // Attach direct OOPIF and nested OOPIF on browserSession.
    relay.receive(
      JSON.stringify({
        id: 10,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-1", flatten: true },
        sessionId: browserSession,
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 11,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-2", flatten: true },
        sessionId: browserSession,
      }),
    );
    // Reject sibling tabs, host windows, and sibling OOPIFs.
    relay.receive(
      JSON.stringify({
        id: 12,
        method: "Target.attachToTarget",
        params: { targetId: "SIBLING-TAB", flatten: true },
        sessionId: browserSession,
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 13,
        method: "Target.attachToTarget",
        params: { targetId: "HOST-WINDOW", flatten: true },
        sessionId: browserSession,
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 14,
        method: "Target.attachToTarget",
        params: { targetId: "SIBLING-OOPIF", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();

    expect(written.find((m) => m["id"] === 10)).toEqual({
      id: 10,
      result: { sessionId: "MANUAL-1" },
      sessionId: browserSession,
    });
    expect(written.find((m) => m["id"] === 11)).toEqual({
      id: 11,
      result: { sessionId: "MANUAL-2" },
      sessionId: browserSession,
    });
    expect(written.find((m) => m["id"] === 12)).toHaveProperty("error");
    expect(written.find((m) => m["id"] === 13)).toHaveProperty("error");
    expect(written.find((m) => m["id"] === 14)).toHaveProperty("error");

    // Intercepted Target.attachedToTarget events routed strictly to browserSession, never t3-preview-page.
    const attachEvents = written.filter((m) => m["method"] === "Target.attachedToTarget");
    expect(
      attachEvents.map((m) => [m["sessionId"], (m["params"] as { sessionId?: string }).sessionId]),
    ).toEqual([
      [browserSession, "MANUAL-1"],
      [browserSession, "MANUAL-2"],
    ]);
    expect(autoAttached).toEqual([
      ["OOPIF-1", "AUTO-1"],
      ["OOPIF-2", "AUTO-2"],
    ]);
    expect(manualAttached).toEqual(["MANUAL-1", "MANUAL-2"]);

    // Once AUTO-1 detaches (recursively pruning AUTO-2), neither targetId can be attached anymore.
    relay.event("Target.detachedFromTarget", { sessionId: "AUTO-1" }, "");
    relay.receive(
      JSON.stringify({
        id: 15,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-1", flatten: true },
        sessionId: browserSession,
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 16,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-2", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();
    expect(written.find((m) => m["id"] === 15)).toHaveProperty("error");
    expect(written.find((m) => m["id"] === 16)).toHaveProperty("error");
  });

  it("hard-rejects forbidden Target.*/Browser.* commands on page/child sessions and unknown sessionIds with -32001", async () => {
    const send = vi.fn<CdpRelayTarget["send"]>(async (method) =>
      method === "Target.attachToTarget" ? { sessionId: "MANUAL-1" } : {},
    );
    const { relay, written, browserSession } = await setupRelay(send);

    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-1",
        targetInfo: { targetId: "OOPIF-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.receive(
      JSON.stringify({
        id: 5,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-1", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();
    send.mockClear();
    written.length = 0;

    const forbidden = [
      "Target.attachToTarget",
      "Target.getTargets",
      "Target.createTarget",
      "Target.closeTarget",
      "Target.activateTarget",
      "Target.setDiscoverTargets",
      "Browser.close",
      "Browser.setWindowBounds",
    ];
    let nextId = 10;
    for (const sessionId of ["t3-preview-page", "AUTO-1", "MANUAL-1"]) {
      for (const method of forbidden) {
        relay.receive(
          JSON.stringify({
            id: nextId++,
            method,
            params: { targetId: "HOST-WINDOW" },
            sessionId,
          }),
        );
      }
    }
    // Unknown / forged sessionId must fail with CDP code -32001.
    const unknownId = nextId++;
    relay.receive(
      JSON.stringify({
        id: unknownId,
        method: "Runtime.evaluate",
        params: { expression: "1" },
        sessionId: "FORGED-SESSION",
      }),
    );
    // Manual session cannot call Target.setAutoAttach or Target.detachFromTarget.
    const manualAutoAttachId = nextId++;
    relay.receive(
      JSON.stringify({
        id: manualAutoAttachId,
        method: "Target.setAutoAttach",
        params: { autoAttach: true },
        sessionId: "MANUAL-1",
      }),
    );
    const detachByTargetId = nextId++;
    relay.receive(
      JSON.stringify({
        id: detachByTargetId,
        method: "Target.detachFromTarget",
        params: { targetId: "SIBLING-TAB" },
        sessionId: "t3-preview-page",
      }),
    );
    await settle();

    expect(send).not.toHaveBeenCalled();
    for (let id = 10; id < unknownId; id++) {
      expect(written.find((m) => m["id"] === id)).toHaveProperty("error");
    }
    expect(written.find((m) => m["id"] === unknownId)).toEqual({
      id: unknownId,
      error: { code: -32001, message: "Session with given id not found." },
      sessionId: "FORGED-SESSION",
    });
    expect(written.find((m) => m["id"] === manualAutoAttachId)).toHaveProperty("error");
    expect(written.find((m) => m["id"] === detachByTargetId)).toHaveProperty("error");

    // Target.getTargetInfo synthesizes page info on page sessions and strips targetId on child sessions.
    relay.receive(
      JSON.stringify({
        id: 200,
        method: "Target.getTargetInfo",
        params: { targetId: "HOST-WINDOW" },
        sessionId: "t3-preview-page",
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 201,
        method: "Target.getTargetInfo",
        params: { targetId: "HOST-WINDOW" },
        sessionId: "MANUAL-1",
      }),
    );
    await settle();
    expect(written.find((m) => m["id"] === 200)).toEqual({
      id: 200,
      result: { targetInfo: expect.objectContaining({ targetId: "GUEST-TARGET", type: "page" }) },
      sessionId: "t3-preview-page",
    });
    expect(send.mock.calls).toEqual([["Target.getTargetInfo", {}, "MANUAL-1"]]);
  });

  it("isolates child session domains, bindings, and resume while rejecting child screencast commands", async () => {
    const send = vi.fn<CdpRelayTarget["send"]>(async (method) =>
      method === "Target.attachToTarget" ? { sessionId: "MANUAL-1" } : {},
    );
    const nativeAcks: Array<number> = [];
    const { relay, written, browserSession } = await setupRelay(send, {
      ackScreencastFrame: (frameId) => nativeAcks.push(frameId),
    });

    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-1",
        targetInfo: { targetId: "OOPIF-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.receive(
      JSON.stringify({
        id: 10,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-1", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();
    send.mockClear();
    written.length = 0;

    // Runtime.enable, Network.enable, Runtime.addBinding, Runtime.runIfWaitingForDebugger bypass page tracking.
    relay.receive(JSON.stringify({ id: 20, method: "Runtime.enable", sessionId: "MANUAL-1" }));
    relay.receive(JSON.stringify({ id: 21, method: "Network.enable", sessionId: "MANUAL-1" }));
    relay.receive(
      JSON.stringify({
        id: 22,
        method: "Runtime.addBinding",
        params: { name: "childBind" },
        sessionId: "MANUAL-1",
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 23,
        method: "Runtime.runIfWaitingForDebugger",
        sessionId: "MANUAL-1",
      }),
    );
    relay.receive(JSON.stringify({ id: 24, method: "Page.startScreencast", sessionId: "AUTO-1" }));
    relay.receive(JSON.stringify({ id: 25, method: "Page.stopScreencast", sessionId: "MANUAL-1" }));
    relay.receive(
      JSON.stringify({
        id: 26,
        method: "Page.screencastFrameAck",
        params: { sessionId: 1 },
        sessionId: "MANUAL-1",
      }),
    );
    await settle();

    // Runtime.disable must NOT have been called for a child session's Runtime.enable.
    expect(send.mock.calls).toEqual([
      ["Runtime.enable", {}, "MANUAL-1", undefined],
      ["Network.enable", {}, "MANUAL-1", undefined],
      ["Runtime.addBinding", { name: "childBind" }, "MANUAL-1", undefined],
      ["Runtime.runIfWaitingForDebugger", {}, "MANUAL-1", undefined],
    ]);
    expect(written.find((m) => m["id"] === 24)).toHaveProperty("error");
    expect(written.find((m) => m["id"] === 25)).toHaveProperty("error");
    expect(written.find((m) => m["id"] === 26)).toHaveProperty("error");
    expect(nativeAcks).toEqual([]);

    // Binding event on MANUAL-1 routes only to MANUAL-1, and page bindingCalled does not leak childBind.
    written.length = 0;
    relay.event("Runtime.bindingCalled", { name: "childBind", payload: "ok" }, "MANUAL-1");
    relay.event("Runtime.bindingCalled", { name: "childBind", payload: "root" }, "");
    expect(written).toEqual([
      {
        method: "Runtime.bindingCalled",
        params: { name: "childBind", payload: "ok" },
        sessionId: "MANUAL-1",
      },
    ]);
  });

  it("keeps live screencast pacing completely invariant across a full OOPIF lifecycle", async () => {
    let relay!: CdpRelayConnection;
    const send = vi.fn<CdpRelayTarget["send"]>(async (method, params) => {
      if (method === "Target.attachToTarget") {
        relay.event(
          "Target.attachedToTarget",
          {
            sessionId: "MANUAL-1",
            targetInfo: { targetId: params["targetId"], type: "iframe", parentId: "GUEST-TARGET" },
            waitingForDebugger: false,
          },
          "",
        );
        return { sessionId: "MANUAL-1" };
      }
      if (method === "Target.detachFromTarget") {
        relay.event("Target.detachedFromTarget", { sessionId: params["sessionId"] }, "");
        return {};
      }
      return {};
    });
    const nativeAcks: Array<number> = [];
    const setup = await setupRelay(send, {
      ackScreencastFrame: (frameId) => nativeAcks.push(frameId),
    });
    relay = setup.relay;
    const { written, browserSession } = setup;

    // Open viewer extra page session and deliver frame 1 + held frames 2..50.
    relay.receive(
      JSON.stringify({
        id: 10,
        method: "Target.attachToTarget",
        params: { targetId: "GUEST-TARGET", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();
    const viewer = (written.find((m) => m["id"] === 10)!["result"] as { sessionId: string })
      .sessionId;
    relay.receive(JSON.stringify({ id: 11, method: "Page.startScreencast", sessionId: viewer }));
    await settle();
    for (let frameId = 1; frameId <= 50; frameId++) {
      relay.event("Page.screencastFrame", { data: "f", sessionId: frameId }, "");
    }
    expect(nativeAcks).toEqual([1]);

    // Full OOPIF attach -> manual session -> isolated-world commands -> manual detach -> iframe removal.
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-1",
        targetInfo: { targetId: "OOPIF-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.receive(
      JSON.stringify({
        id: 12,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-1", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();
    relay.receive(
      JSON.stringify({
        id: 13,
        method: "Page.createIsolatedWorld",
        params: { frameId: "OOPIF-1" },
        sessionId: "MANUAL-1",
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 14,
        method: "Page.screencastFrameAck",
        params: { sessionId: 1 },
        sessionId: "MANUAL-1",
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 15,
        method: "Target.detachFromTarget",
        params: { sessionId: "MANUAL-1" },
        sessionId: browserSession,
      }),
    );
    await settle();
    relay.event("Target.detachedFromTarget", { sessionId: "AUTO-1" }, "");

    // Screencast pacing is completely untouched by child sessions.
    expect(nativeAcks).toEqual([1]);

    written.length = 0;
    relay.receive(
      JSON.stringify({
        id: 16,
        method: "Page.screencastFrameAck",
        params: { sessionId: 1 },
        sessionId: viewer,
      }),
    );
    await settle();
    const viewerFrames = written
      .filter((m) => m["method"] === "Page.screencastFrame" && m["sessionId"] === viewer)
      .map((m) => (m["params"] as { sessionId: number }).sessionId);
    expect(viewerFrames).toEqual([50]);
    expect(nativeAcks).toEqual([1, 2]);
  });

  it("handles manual detach, recursive subtree pruning, overlapping swap sessions, and dispose()", async () => {
    const autoDetached: Array<string> = [];
    const manualDetached: Array<string> = [];
    const autoAttached: Array<[string, string]> = [];
    let relay!: CdpRelayConnection;
    const send = vi.fn<CdpRelayTarget["send"]>(async (method, params) => {
      if (method === "Target.attachToTarget") {
        const sessionId = `MANUAL-${params["targetId"]}`;
        relay.event(
          "Target.attachedToTarget",
          {
            sessionId,
            targetInfo: { targetId: params["targetId"], type: "iframe", parentId: "GUEST-TARGET" },
            waitingForDebugger: false,
          },
          "",
        );
        return { sessionId };
      }
      if (method === "Target.detachFromTarget") {
        relay.event("Target.detachedFromTarget", { sessionId: params["sessionId"] }, "");
        return {};
      }
      return {};
    });
    const setup = await setupRelay(send, {
      autoFrameAttached: (targetId, sessionId) => autoAttached.push([targetId, sessionId]),
      autoFrameDetached: (sessionId) => autoDetached.push(sessionId),
      manualFrameDetached: (sessionId) => manualDetached.push(sessionId),
    });
    relay = setup.relay;
    const { written, browserSession } = setup;

    // Attach direct OOPIF-1, nested OOPIF-2, and an overlapping swap session for OOPIF-1.
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-1",
        targetInfo: { targetId: "OOPIF-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-2",
        targetInfo: { targetId: "OOPIF-2", type: "iframe", parentId: "OOPIF-1" },
        waitingForDebugger: false,
      },
      "AUTO-1",
    );
    relay.event(
      "Target.attachedToTarget",
      {
        sessionId: "AUTO-1-SWAP",
        targetInfo: { targetId: "OOPIF-1", type: "iframe", parentId: "GUEST-TARGET" },
        waitingForDebugger: false,
      },
      "",
    );

    // Open manual session on OOPIF-1 and explicitly detach it; AUTO-1 must stay alive.
    relay.receive(
      JSON.stringify({
        id: 10,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-1", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();
    written.length = 0;

    relay.receive(
      JSON.stringify({
        id: 11,
        method: "Target.detachFromTarget",
        params: { sessionId: "MANUAL-OOPIF-1" },
        sessionId: browserSession,
      }),
    );
    await settle();
    expect(written.filter((m) => m["method"] === "Target.detachedFromTarget")).toEqual([
      {
        method: "Target.detachedFromTarget",
        params: { sessionId: "MANUAL-OOPIF-1" },
        sessionId: browserSession,
      },
    ]);
    expect(manualDetached).toEqual(["MANUAL-OOPIF-1"]);

    // Subsequent commands on detached manual session fail with -32001, while AUTO-1 still works.
    relay.receive(JSON.stringify({ id: 12, method: "DOM.enable", sessionId: "MANUAL-OOPIF-1" }));
    relay.receive(JSON.stringify({ id: 13, method: "DOM.enable", sessionId: "AUTO-1" }));
    await settle();
    expect(written.find((m) => m["id"] === 12)).toEqual({
      id: 12,
      error: { code: -32001, message: "Session with given id not found." },
      sessionId: "MANUAL-OOPIF-1",
    });
    expect(written.find((m) => m["id"] === 13)).toEqual({
      id: 13,
      result: {},
      sessionId: "AUTO-1",
    });

    // Detaching AUTO-1 recursively prunes AUTO-2, while AUTO-1-SWAP preserves ownership of OOPIF-1.
    written.length = 0;
    relay.event("Target.detachedFromTarget", { sessionId: "AUTO-1" }, "");
    expect(autoDetached).toEqual(["AUTO-1", "AUTO-2"]);
    expect(autoAttached.at(-1)).toEqual(["OOPIF-1", "AUTO-1-SWAP"]);
    expect(written).toEqual([
      {
        method: "Target.detachedFromTarget",
        params: { sessionId: "AUTO-1" },
        sessionId: "t3-preview-page",
      },
    ]);

    // OOPIF-2 is gone, OOPIF-1 is still attachable via AUTO-1-SWAP.
    relay.receive(
      JSON.stringify({
        id: 14,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-2", flatten: true },
        sessionId: browserSession,
      }),
    );
    relay.receive(
      JSON.stringify({
        id: 15,
        method: "Target.attachToTarget",
        params: { targetId: "OOPIF-1", flatten: true },
        sessionId: browserSession,
      }),
    );
    await settle();
    expect(written.find((m) => m["id"] === 14)).toHaveProperty("error");
    expect(written.find((m) => m["id"] === 15)).toEqual({
      id: 15,
      result: { sessionId: "MANUAL-OOPIF-1" },
      sessionId: browserSession,
    });

    // dispose() explicitly detaches remaining manual sessions and disables auto-attach (idempotently).
    send.mockClear();
    relay.dispose();
    relay.dispose();
    expect(send.mock.calls).toEqual([
      ["Target.detachFromTarget", { sessionId: "MANUAL-OOPIF-1" }, undefined],
      [
        "Target.setAutoAttach",
        { autoAttach: false, waitForDebuggerOnStart: false, flatten: true },
        undefined,
      ],
    ]);
    expect(manualDetached).toEqual(["MANUAL-OOPIF-1", "MANUAL-OOPIF-1"]);
    expect(autoDetached).toEqual(["AUTO-1", "AUTO-2", "AUTO-1-SWAP"]);
  });
});
