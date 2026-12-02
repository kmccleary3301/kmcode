import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, expect, it } from "vite-plus/test";

import { linkedThreadSurface } from "../linkedThreadSurface";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { openLinkedThreadRead } from "./sideChatPane";

const panelRef = scopeThreadRef(EnvironmentId.make("source"), ThreadId.make("parent"));
const target = {
  viaEnvironmentId: panelRef.environmentId,
  environmentId: EnvironmentId.make("linked"),
  threadId: ThreadId.make("remote-thread"),
  label: "Build machine",
  title: "Remote work",
};

beforeEach(() => {
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

it("opens a linked thread in its parent thread's panel", () => {
  let navigated = false;
  openLinkedThreadRead({
    panelRef,
    target,
    intent: "primary",
    navigateOnMain: () => {
      navigated = true;
    },
  });

  expect(navigated).toBe(false);
  expect(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, panelRef),
  ).toEqual(linkedThreadSurface(target));
});

it("opens a linked thread in the main view for alternate activation", () => {
  let navigated = false;
  openLinkedThreadRead({
    panelRef,
    target,
    intent: "alternate",
    navigateOnMain: () => {
      navigated = true;
    },
  });

  expect(navigated).toBe(true);
  expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, panelRef)).toBe(
    null,
  );
});
