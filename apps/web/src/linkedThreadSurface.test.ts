import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  decodeLinkedThreadSurface,
  linkedThreadRouteParams,
  linkedThreadSurface,
  linkedThreadTitle,
} from "./linkedThreadSurface";

const target = {
  viaEnvironmentId: EnvironmentId.make("via-env"),
  environmentId: EnvironmentId.make("linked-env"),
  threadId: ThreadId.make("linked-thread"),
  label: "Build host",
  title: "Fix the failing build",
};

describe("linkedThreadSurface", () => {
  it("keys a tab by both environments and the thread", () => {
    expect(linkedThreadSurface(target)).toEqual({
      id: "linked-thread:via-env:linked-env:linked-thread",
      kind: "linked-thread",
      ...target,
    });
  });

  it("rebuilds a saved surface identity and rejects incomplete state", () => {
    const surface = linkedThreadSurface(target);
    expect(decodeLinkedThreadSurface(surface)).toEqual(surface);
    expect(
      decodeLinkedThreadSurface({
        kind: "linked-thread",
        id: "linked-thread:bad",
        viaEnvironmentId: target.viaEnvironmentId,
      }),
    ).toBeNull();
  });

  it("routes linked reads with both environment identities", () => {
    expect(linkedThreadRouteParams(target)).toEqual({
      viaEnvironmentId: target.viaEnvironmentId,
      linkedEnvironmentId: target.environmentId,
      linkedThreadId: target.threadId,
    });
  });

  it("uses the linked thread title when available", () => {
    expect(linkedThreadTitle(target, "Thread on Build host")).toBe("Fix the failing build");
    expect(linkedThreadTitle({ title: "  " }, "Thread on Build host")).toBe("Thread on Build host");
  });
});
