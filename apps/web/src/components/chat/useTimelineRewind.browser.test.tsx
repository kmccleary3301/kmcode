import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  RunId,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useRouterState } from "@tanstack/react-router";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { useTimelineRewind } from "./useTimelineRewind";

const mocks = vi.hoisted(() => ({
  waitForThreadShell: vi.fn<(threadRef: ScopedThreadRef) => Promise<boolean>>(),
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  waitForThreadShell: mocks.waitForThreadShell,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success" }),
}));

const environmentId = EnvironmentId.make("fork-environment");
const sourceThreadId = ThreadId.make("source");
const otherThreadId = ThreadId.make("other");
const sourcePath = `/${environmentId}/${sourceThreadId}`;

function ForkButton({ onFinished }: { onFinished: () => void }) {
  // Like ChatView, the rendered thread follows the committed match, not a pending navigation.
  const pathname = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).pathname,
  });
  const routeThreadRef = {
    environmentId,
    threadId: pathname === sourcePath ? sourceThreadId : otherThreadId,
  };
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const currentRouteThreadKeyRef = useRef<string | null>(routeThreadKey);
  const { onForkFromRunStable } = useTimelineRewind({
    environmentId,
    routeThreadRef,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread: makeThreadFixture({ ...routeThreadRef, title: "Source chat" }),
    serverProjection: null,
    timelineMessages: [],
    phase: "ready",
    isSendBusy: false,
    isRevertingCheckpoint: false,
    supportsConversationRollback: true,
    activeEnvironmentUnavailable: false,
    activeEnvironmentUnavailableLabel: null,
    promptRef: { current: "" },
    composerRef: { current: null },
    composerDraftTarget: routeThreadRef,
    setThreadError: () => {},
  });
  return (
    <button
      type="button"
      onClick={() =>
        void onForkFromRunStable({ sourceThreadId, runId: RunId.make("reply") }).then(onFinished)
      }
    >
      Fork from this response
    </button>
  );
}

function RevertButton({ onError }: { readonly onError: (error: string | null) => void }) {
  const routeThreadRef = { environmentId, threadId: sourceThreadId };
  const routeThreadKey = scopedThreadKey(routeThreadRef);
  const { onRevertTimelineTurnStable } = useTimelineRewind({
    environmentId,
    routeThreadRef,
    routeThreadKey,
    currentRouteThreadKeyRef: { current: routeThreadKey },
    activeThread: makeThreadFixture({ ...routeThreadRef, title: "Source chat" }),
    serverProjection: null,
    timelineMessages: [],
    phase: "ready",
    isSendBusy: false,
    isRevertingCheckpoint: true,
    supportsConversationRollback: true,
    activeEnvironmentUnavailable: false,
    activeEnvironmentUnavailableLabel: null,
    promptRef: { current: "" },
    composerRef: { current: null },
    composerDraftTarget: routeThreadRef,
    setThreadError: (_threadId, error) => onError(error),
  });
  return (
    <button type="button" onClick={() => onRevertTimelineTurnStable(1, MessageId.make("missing"))}>
      Edit from here
    </button>
  );
}

it("explains when a checkpoint rewind is already in progress", async () => {
  const error = Promise.withResolvers<string | null>();
  await using screen = await render(<RevertButton onError={error.resolve} />, {
    router: sourcePath,
  });
  await screen.getByRole("button", { name: "Edit from here" }).click();

  await expect(error.promise).resolves.toBe("A checkpoint rewind is already in progress.");
});

it("opens the response fork when the user stays in its source chat", async () => {
  const finished = Promise.withResolvers<void>();
  mocks.waitForThreadShell.mockResolvedValue(true);
  await using screen = await render(<ForkButton onFinished={finished.resolve} />, {
    router: sourcePath,
  });
  await screen.getByRole("button", { name: "Fork from this response" }).click();
  await finished.promise;

  const [forkRef] = mocks.waitForThreadShell.mock.lastCall!;
  expect(screen.router!.state.location.pathname).toBe(
    `/${forkRef.environmentId}/${forkRef.threadId}`,
  );
});
