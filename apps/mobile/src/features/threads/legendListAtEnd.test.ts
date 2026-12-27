import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import type { LegendListRef } from "@legendapp/list/react-native";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  THREAD_FEED_MAINTAIN_SCROLL_AT_END,
  landAtThreadFeedEnd,
  shouldCatchUpThreadFeed,
  threadFeedEndThreshold,
} from "./threadFeedEndFollow";

const require = NodeModule.createRequire(import.meta.url);

interface ListInternals {
  readonly checkAtBottom: (ctx: unknown) => void;
  readonly settleUserScroll: (ctx: unknown) => void;
}

// The end checks are internal to the patched bundle; expose them from the native build as seen on iOS.
function loadPatchedListInternals(): ListInternals {
  const webBundlePath = require.resolve("@legendapp/list/react-native");
  const bundlePath = NodePath.join(NodePath.dirname(webBundlePath), "react-native.js");
  const source = `${NodeFS.readFileSync(bundlePath, "utf8")}\nmodule.exports.internals = { checkAtBottom, settleUserScroll };`;
  const inert: object = new Proxy(function () {}, {
    get: (_target, key) => (key === Symbol.toPrimitive ? () => "" : inert),
    apply: () => inert,
    construct: () => inert,
  });
  const withInertFallback = (target: object) =>
    new Proxy(target, {
      get: (object, key) => (key in object ? Reflect.get(object, key) : inert),
    });
  const reactNative = withInertFallback({ Platform: withInertFallback({ OS: "ios" }) });
  const module = { exports: {} as { internals?: ListInternals } };
  NodeVM.compileFunction(source, ["exports", "require", "module"], { filename: bundlePath })(
    module.exports,
    (id: string) => (id === "react-native" ? reactNative : inert),
    module,
  );
  const internals = module.exports.internals;
  if (!internals) throw new Error(`list internals not found in ${bundlePath}`);
  return internals;
}

const { checkAtBottom, settleUserScroll } = loadPatchedListInternals();

// iPhone 17 Pro thread feed: header inset 116, composer inset 142.5, rows 693.29,
// so the end rests at -38.21 and the start at -116.
const scrollLength = 874;
const insetTop = 116;
const insetBottom = 142.5;
const contentSize = 835.79;

function createFeedList(scroll: number, rowsLength = contentSize - insetBottom) {
  const values = new Map<string, unknown>([["totalSize", rowsLength]]);
  const ctx = {
    values,
    listeners: new Map(),
    scrollAxisGap: 0,
    state: {
      queuedInitialLayout: true,
      didFinishInitialScroll: true,
      scroll,
      scrollLength,
      scheduledWork: { cancel: () => {}, has: () => false },
      props: {
        data: [{}],
        contentInset: { top: insetTop, bottom: insetBottom },
        maintainScrollAtEnd: THREAD_FEED_MAINTAIN_SCROLL_AT_END,
        maintainScrollAtEndThreshold: threadFeedEndThreshold(scrollLength),
        onEndReachedThreshold: 0.5,
      },
    },
  };
  return { ctx, values };
}

function isAtEnd(scroll: number, rowsLength?: number) {
  const { ctx, values } = createFeedList(scroll, rowsLength);
  checkAtBottom(ctx);
  return values.get("isAtEnd");
}

describe("thread feed burst follow", () => {
  const burst = { distanceFromEnd: 3390, scrollLength: 801, isFollowingEnd: true };

  it("retargets a clamped burst without interrupting ordinary animated growth", () => {
    expect(shouldCatchUpThreadFeed(burst, false)).toBe(true);
    expect(shouldCatchUpThreadFeed({ ...burst, distanceFromEnd: 36 }, false)).toBe(false);
  });

  it("does not take over a drag or a detached reader", () => {
    expect(shouldCatchUpThreadFeed(burst, true)).toBe(false);
    expect(shouldCatchUpThreadFeed({ ...burst, isFollowingEnd: false }, false)).toBe(false);
  });
});

describe("patched LegendList end detection in the thread feed", () => {
  it("follows a fractionally short landing but leaves a reader above the end alone", () => {
    const atRest = (gap: number) => {
      const { ctx, values } = createFeedList(contentSize - scrollLength - gap);
      settleUserScroll({ ...ctx, state: { ...ctx.state, userScrollContentSize: contentSize } });
      return values.get("isFollowingEnd");
    };
    expect(atRest(1.4)).toBe(true);
    expect(atRest(3)).toBe(false);
    expect(atRest(77.8)).toBe(false);
  });

  it("does not report the start edge as the end when content overflows below the header inset", () => {
    expect(isAtEnd(contentSize - scrollLength)).toBe(true);
    expect(isAtEnd(-insetTop, 758 - insetBottom), "content that exactly fits").toBe(true);

    expect(
      isAtEnd(-insetTop),
      "a feed pulled to its start edge (scroll -116) is 77.8pt from its end",
    ).toBe(false);
    expect(isAtEnd(-114), "a feed just below its start edge is 75.8pt from its end").toBe(false);
  });
});

it("keeps a cold feed covered until the mounted tail and insets settle even if follow drops", () => {
  const onLanded = vi.fn();
  let advance = () => {};
  vi.stubGlobal("requestAnimationFrame", (next: () => void) => {
    advance = next;
    return 1;
  });
  let bottom = 700;
  let tail = 0;
  let gap = 466;
  let length = 12400;
  const list = {
    getState: () => ({
      data: [{}],
      isFollowingEnd: false,
      contentLength: length,
      distanceFromEnd: gap,
      elementAtIndex: () =>
        tail
          ? {
              getBoundingClientRect: () => ({
                top: tail - 60,
                bottom: tail,
                width: 400,
                height: 60,
              }),
            }
          : null,
    }),
  } as unknown as LegendListRef;
  try {
    landAtThreadFeedEnd({
      list: () => list,
      viewport: () => ({ top: 80, bottom }),
      clearsCard: () => true,
      isDragging: () => false,
      onLanded,
    });
    for (let i = 0; i < 6; i++) advance();
    gap = 0;
    for (let i = 0; i < 6; i++) advance();
    tail = 650;
    for (let i = 0; i < 3; i++) advance();
    bottom = 680;
    // Live text keeps increasing the content length while the tail stays in place.
    for (let i = 0; i < 3; i++) {
      length += 18;
      advance();
    }
    expect(onLanded).not.toHaveBeenCalled();
    advance();
    expect(onLanded).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reveals the working state when a window has no presented rows to measure", () => {
  const onLanded = vi.fn();
  let advance = () => {};
  vi.stubGlobal("requestAnimationFrame", (next: () => void) => {
    advance = next;
    return 1;
  });
  try {
    const list = { getState: () => ({ data: [] }) } as unknown as LegendListRef;
    landAtThreadFeedEnd({
      list: () => list,
      viewport: () => ({ top: 80, bottom: 700 }),
      clearsCard: () => true,
      isDragging: () => false,
      onLanded,
    });
    advance();
    expect(onLanded).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
