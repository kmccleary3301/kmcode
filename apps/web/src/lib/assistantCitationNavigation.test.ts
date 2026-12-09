import { EnvironmentId, MessageId, ThreadId, type AssistantCitation } from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import {
  assistantCitationFromLocation,
  assistantCitationNavigation,
  selectAssistantCitationHref,
  selectAssistantCitationKey,
} from "./assistantCitationNavigation";

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("environment-one"),
  threadId: ThreadId.make("thread-one"),
  messageId: MessageId.make("assistant-one"),
  text: "first line\n\tsecond line (with a #hash & spaces) 🚀",
  start: 12,
  end: 59,
  prefix: "Before:\n",
  suffix: "\nAfter.",
};

function createCitationRouter(initialEntry = "/environment-one/thread-one") {
  const root = createRootRoute();
  const thread = createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" });
  return createRouter({
    routeTree: root.addChildren([thread]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

describe("assistant citation navigation", () => {
  it("preserves encoded quote whitespace through router navigation and reload", async () => {
    const router = createCitationRouter();
    await router.navigate(assistantCitationNavigation(citation));

    expect(assistantCitationFromLocation(router.state.location.href)).toEqual(citation);
    expect(selectAssistantCitationHref(router.state.location)).toBe(router.state.location.href);
    expect(selectAssistantCitationKey(router.state.location)).toBe(
      router.state.location.state.assistantCitationActivation,
    );
    let href = router.history.location.href;
    for (let reload = 0; reload < 3; reload++) {
      const reloaded = createCitationRouter(href);
      await reloaded.load();
      // A reload loses the activation, so the history key stands in.
      expect(selectAssistantCitationKey(reloaded.state.location)).toBe(
        reloaded.state.location.state.__TSR_key ?? null,
      );
      // Route normalization rebuilds the current location from its decoded hash.
      await reloaded.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: citation.environmentId, threadId: citation.threadId },
        hash: true,
        replace: true,
      });
      href = reloaded.history.location.href;
      expect(assistantCitationFromLocation(href)).toEqual(citation);
    }
  });

  it("reactivates an identical citation instead of deduplicating its navigation", async () => {
    const router = createCitationRouter();
    await router.navigate(assistantCitationNavigation(citation));
    const previous = router.state.location;
    await router.navigate(assistantCitationNavigation(citation));

    expect(router.state.location.href).toBe(previous.href);
    expect(router.state.location.state.assistantCitationActivation).not.toBe(
      previous.state.assistantCitationActivation,
    );
    expect(selectAssistantCitationHref(router.state.location)).toBe(previous.href);
    expect(selectAssistantCitationKey(router.state.location)).not.toBe(
      selectAssistantCitationKey(previous),
    );
    expect(router.history.length).toBe(3);
    expect(assistantCitationFromLocation(router.state.location.href)).toEqual(citation);
  });

  it("selects nothing from a location that holds no quote", async () => {
    const router = createCitationRouter();
    await router.load();
    const select = () => [
      selectAssistantCitationHref(router.state.location),
      selectAssistantCitationKey(router.state.location),
    ];
    expect(select()).toEqual([null, null]);
    // Each navigation gets a new history key; without a quote it must not reach a reader.
    for (const href of [
      "/environment-one/thread-two",
      "/environment-one/thread-two#section",
      "/environment-one/thread-two#assistant-citation",
      "/environment-one/thread-two?note=%23assistant-citation%3Dx",
    ]) {
      await router.navigate({ href });
      expect(router.state.location.state.__TSR_key).toBeDefined();
      expect(select()).toEqual([null, null]);
    }
  });

  it("ignores non-citation fragments and missing fragments", () => {
    expect(assistantCitationFromLocation("/environment-one/thread-one")).toBeNull();
    expect(
      assistantCitationFromLocation("/environment-one/thread-one#ordinary-heading"),
    ).toBeNull();
    expect(assistantCitationFromLocation("/a/b#assistant-citation=%invalid")).toBeNull();
    expect(
      assistantCitationFromLocation(`/a/b#assistant-citation=${"a".repeat(140_000)}`),
    ).toBeNull();
  });
});
