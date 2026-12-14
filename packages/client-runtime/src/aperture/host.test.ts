import { describe, expect, it } from "vite-plus/test";
import type { ApertureFetchStreamEvent } from "@t3tools/contracts";
import {
  APERTURE_EMBED_PROTOCOL,
  type ApertureEmbedHostMessage,
  type ApertureEmbedMode,
  type ApertureEmbedTheme,
} from "@t3tools/shared/apertureEmbed";

import {
  makeApertureEmbedHost,
  type ApertureEmbedHost,
  type ApertureEmbedHostFetchRequest,
  type ApertureEmbedHostFetchResult,
  type ApertureEmbedHostOptions,
} from "./host.ts";

const THEME: ApertureEmbedTheme = {
  appearance: "light",
  vizTheme: "default",
  tokens: { foreground: "#111" },
};
const DARK_THEME: ApertureEmbedTheme = {
  appearance: "dark",
  vizTheme: "night",
  tokens: { foreground: "#eee" },
};
const LIVE_MODE: ApertureEmbedMode = { kind: "live" };
const PINNED_MODE: ApertureEmbedMode = { kind: "pinned", asOf: "2026-01-02T03:04:05Z" };

interface PendingFetch {
  readonly request: ApertureEmbedHostFetchRequest;
  readonly onEvent: (event: ApertureFetchStreamEvent) => void;
  readonly signal: AbortSignal;
  readonly resolve: (result: ApertureEmbedHostFetchResult) => void;
  readonly reject: (reason: unknown) => void;
}

interface ApertureHostHarness {
  readonly host: ApertureEmbedHost;
  readonly posts: Array<{ readonly message: ApertureEmbedHostMessage; readonly transfer: Transferable[] }>;
  readonly fetches: PendingFetch[];
  readonly readyVersions: string[];
  readonly mismatchedProtocols: unknown[];
  readonly heights: number[];
}

function makeHarness(input?: {
  readonly mode?: ApertureEmbedMode;
  readonly visible?: boolean;
}): ApertureHostHarness {
  const posts: ApertureHostHarness["posts"] = [];
  const fetches: PendingFetch[] = [];
  const readyVersions: string[] = [];
  const mismatchedProtocols: unknown[] = [];
  const heights: number[] = [];
  const host = makeApertureEmbedHost({
    post: (message, transfer) => posts.push({ message, transfer: transfer ?? [] }),
    content: { kind: "figure", spec: { mark: "bar" }, entity: "entity-1", project: "project-1" },
    size: { width: 640, maxHeight: 320 },
    theme: THEME,
    mode: input?.mode ?? LIVE_MODE,
    visible: input?.visible ?? true,
    fetch: (request, onEvent, signal) => {
      const { promise, resolve, reject } = Promise.withResolvers<ApertureEmbedHostFetchResult>();
      fetches.push({ request, onEvent, signal, resolve, reject });
      return promise;
    },
    onReady: (runtimeVersion) => readyVersions.push(runtimeVersion),
    onProtocolMismatch: (protocol) => mismatchedProtocols.push(protocol),
    onSize: (height) => heights.push(height),
    onError: () => undefined,
  });
  return { host, posts, fetches, readyVersions, mismatchedProtocols, heights };
}

function ready(host: ApertureEmbedHost, runtimeVersion = "1.2.3") {
  host.receive({
    v: APERTURE_EMBED_PROTOCOL,
    type: "embed/ready",
    protocol: APERTURE_EMBED_PROTOCOL,
    runtimeVersion,
  });
}

function request(host: ApertureEmbedHost, id: string) {
  host.receive({
    v: APERTURE_EMBED_PROTOCOL,
    type: "embed/fetch",
    id,
    method: "GET",
    path: "/api/run",
    body: null,
    accept: null,
  });
}

function fetchAt(fetches: ReadonlyArray<PendingFetch>, index: number): PendingFetch {
  const result = fetches[index];
  if (result === undefined) throw new Error(`Missing fetch request ${index}.`);
  return result;
}

describe("Aperture embed host", () => {
  it("initializes once with latest settings and rejects a different protocol", () => {
    const harness = makeHarness({ visible: false });
    harness.host.setTheme(DARK_THEME);
    harness.host.setMode(PINNED_MODE);
    harness.host.setWidth(900);
    harness.host.receive({ type: "embed/ready", protocol: 7, v: 7, runtimeVersion: "old" });
    expect(harness.mismatchedProtocols).toEqual([7]);
    expect(harness.posts).toEqual([]);
    ready(harness.host);
    expect(harness.readyVersions).toEqual([]);

    const matching = makeHarness({ visible: false });
    matching.host.setTheme(DARK_THEME);
    matching.host.setMode(PINNED_MODE);
    matching.host.setWidth(900);
    ready(matching.host);
    ready(matching.host, "runtime-10");
    expect(matching.readyVersions).toEqual(["1.2.3"]);
    expect(matching.posts.map(({ message }) => message.type)).toEqual([
      "embed/init",
      "embed/visibility",
    ]);
    const init = matching.posts[0]?.message;
    expect(init?.type).toBe("embed/init");
    if (init?.type === "embed/init") {
      expect(init.theme).toBe(DARK_THEME);
      expect(init.mode).toBe(PINNED_MODE);
      expect(init.size).toEqual({ width: 900, maxHeight: 320 });
      expect(init.spec).toEqual({ mark: "bar" });
    }
  });

  it("relays stream events in order with an exact transferable chunk copy", () => {
    const harness = makeHarness();
    ready(harness.host);
    harness.posts.length = 0;
    request(harness.host, "request-1");
    const fetch = fetchAt(harness.fetches, 0);
    const source = new Uint8Array([90, 4, 5, 91]);
    fetch.onEvent({
      type: "head",
      status: 200,
      statusText: "OK",
      headers: [["content-type", "text/event-stream"]],
    });
    fetch.onEvent({ type: "chunk", data: source.subarray(1, 3) });
    fetch.onEvent({ type: "end" });

    expect(fetch.request).toEqual({
      method: "GET",
      path: "/api/run",
      body: null,
      accept: null,
      mode: "live",
    });
    expect(harness.posts.map(({ message }) => message.type)).toEqual([
      "embed/fetch-head",
      "embed/fetch-chunk",
      "embed/fetch-end",
    ]);
    const chunk = harness.posts[1]?.message;
    expect(chunk?.type).toBe("embed/fetch-chunk");
    if (chunk?.type === "embed/fetch-chunk") {
      expect([...new Uint8Array(chunk.bytes)]).toEqual([4, 5]);
      expect(chunk.bytes).not.toBe(source.buffer);
      expect(harness.posts[1]?.transfer[0]).toBe(chunk.bytes);
    }
    fetch.resolve({ _tag: "end" });
  });

  it("aborts live requests when pinned and ignores their late events", () => {
    const harness = makeHarness();
    ready(harness.host);
    harness.posts.length = 0;
    request(harness.host, "live");
    const live = fetchAt(harness.fetches, 0);
    harness.host.setMode(PINNED_MODE);
    live.onEvent({ type: "end" });
    expect(live.request.mode).toBe("live");
    expect(live.signal.aborted).toBe(true);
    expect(harness.posts.map(({ message }) => message.type)).toEqual([
      "embed/mode",
      "embed/fetch-error",
    ]);
    expect(harness.posts[1]?.message).toMatchObject({
      type: "embed/fetch-error",
      id: "live",
      code: "aborted",
    });
  });

  it("aborts outstanding work on dispose and clamps finite heights", () => {
    const harness = makeHarness();
    ready(harness.host);
    harness.posts.length = 0;
    request(harness.host, "open");
    const pending = fetchAt(harness.fetches, 0);
    harness.host.dispose();
    expect(pending.signal.aborted).toBe(true);
    pending.onEvent({ type: "end" });
    expect(harness.posts).toEqual([]);

    const sized = makeHarness();
    ready(sized.host);
    sized.host.receive({ v: APERTURE_EMBED_PROTOCOL, type: "embed/size", height: Number.NaN });
    sized.host.receive({
      v: APERTURE_EMBED_PROTOCOL,
      type: "embed/size",
      height: Number.POSITIVE_INFINITY,
    });
    sized.host.receive({ v: APERTURE_EMBED_PROTOCOL, type: "embed/size", height: -3 });
    sized.host.receive({ v: APERTURE_EMBED_PROTOCOL, type: "embed/size", height: 99.6 });
    sized.host.receive({ v: APERTURE_EMBED_PROTOCOL, type: "embed/size", height: 1000 });
    expect(sized.heights).toEqual([80, 100, 320]);
  });
});
