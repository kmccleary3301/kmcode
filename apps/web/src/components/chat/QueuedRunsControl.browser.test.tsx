import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import { RunId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, type Atom, AtomRegistry } from "effect/reactivity";
import { createRef, Profiler, useRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
  workflow: null as unknown,
  commandResult: undefined as unknown,
  commandCalls: 0,
}));

vi.mock(import("@t3tools/client-runtime/state/thread-workflows"), async (importOriginal) => ({
  ...(await importOriginal()),
  deriveThreadQueueWorkflowState: (() => state.workflow) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  // The linked environment is connected, but its thread is not in the loaded shell.
  useQuietThreadShell: ((target: { readonly environmentId: string } | null) =>
    target === null || target.environmentId === "environment:linked"
      ? null
      : { title: "Release lead" }) as never,
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === "environment:linked" ? { environmentId } : null) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: { tasks: [{ id: "task:webhook", title: "PR dispatcher" }] },
  })) as never,
}));

// The thread detail atoms are real, fed by one state atom the test writes.
vi.mock(import("../../state/threads"), async (importOriginal) => {
  const { createEnvironmentThreadDetailAtoms, EMPTY_ENVIRONMENT_THREAD_STATE } =
    await import("@t3tools/client-runtime/state/threads");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const { makeThreadProjectionFixture } = await import("../../test-fixtures");
  state.threadState = Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(makeThreadProjectionFixture()),
    }),
  ).pipe(Atom.keepAlive);
  return {
    ...(await importOriginal()),
    environmentThreadDetails: createEnvironmentThreadDetailAtoms(() => state.threadState),
  };
});

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async () => {
    state.commandCalls += 1;
    return state.commandResult;
  }) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map((resource) => `https://assets.test/${resource.attachmentId}`)) as never,
}));

import "~/index.css";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";

import { act, render as renderUi } from "../../../test/render";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./QueuedRunsControl";
import { useQueuedFlight } from "./useQueuedFlight";
import { QueuedDeparture } from "./QueuedDeparture";
import { createRowGlide, GLIDE_ID } from "./rowGlide";

function setup() {
  state.workflow = null;
  state.commandResult = undefined;
  state.commandCalls = 0;
}

const baseProps = {
  canOperateThread: true,
  environmentId: "environment:test" as never,
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
  timestampFormat: "locale",
  onOpenThread: () => undefined,
  onImageExpand: () => undefined,
  flightRef: { current: undefined },
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(props: Partial<ComponentProps<typeof QueuedRunsControl>> = {}) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

it("does not re-render while assistant text streams into the thread", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Run the tests next",
        attachments: [],
      },
    ],
  };
  const base = makeThreadProjectionFixture();
  // Each delta replaces only the streaming reply; every other item keeps its identity.
  const timeline = makeStreamingTimelineFixture().visibleTurnItems;
  const thread = (text: string, done = false) => {
    const items = timeline.map((entry) =>
      entry.item.type === "assistant_message" && entry.item.streaming
        ? {
            ...entry,
            item: done
              ? { ...entry.item, text, streaming: false, status: "completed" as const }
              : { ...entry.item, text },
          }
        : entry,
    );
    return AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...base,
        turnItems: items.map(({ item }) => item),
        visibleTurnItems: items,
      }),
    });
  };
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  registry.set(state.threadState, thread("Hel"));
  let renders = 0;
  await using _screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <Profiler id="queue" onRender={() => (renders += 1)}>
        <QueuedRunsControl {...baseProps} />
      </Profiler>
    </RegistryContext.Provider>,
  );
  await expect.element(page.getByText("Run the tests next", { exact: true })).toBeVisible();
  const settled = renders;

  await act(() => registry.set(state.threadState, thread("Hello")));
  await act(() => registry.set(state.threadState, thread("Hello there")));
  expect(renders).toBe(settled);

  await act(() => registry.set(state.threadState, thread("Hello there", true)));
  expect(renders).toBeGreaterThan(settled);
});

it("keeps the send shortcut without sending while editing the first queued message", async () => {
  setup();
  const firstRunId = RunId.make("run:first");
  const secondRunId = RunId.make("run:second");
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: firstRunId, userMessageId: "message:first" },
        text: "First follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
      {
        run: { id: secondRunId, userMessageId: "message:second" },
        text: "Second follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using screen = await renderQueue({ ref, editingRunId: firstRunId });

  await expect.element(page.getByText("First follow up", { exact: true })).toBeVisible();
  expect(ref.current?.steerNext(false)).toBe(true);
  expect(state.commandCalls).toBe(0);

  await screen.rerender(<QueuedRunsControl {...baseProps} ref={ref} editingRunId={secondRunId} />);
  await act(async () => {
    expect(ref.current?.steerNext(false)).toBe(true);
  });
  expect(state.commandCalls).toBe(1);
  const moveDown = page.getByRole("button", { name: "Move down" });
  await expect.element(moveDown).toBeEnabled();
  await screen.rerender(<QueuedRunsControl {...baseProps} canOperateThread={false} />);
  await expect.element(moveDown).not.toBeInTheDocument();
});

it("fills the queued card until a refused steer returns it to the queue", async () => {
  setup();
  const failure = AsyncResult.fail(new Error("Turn ended"));
  const answer = Promise.withResolvers<typeof failure>();
  state.commandResult = answer.promise;
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: RunId.make("run:queued"), userMessageId: "message:queued" },
        text: "Check the rows",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using screen = await renderQueue({ ref });
  const card = screen.container.querySelector<HTMLElement>("[data-queued-message-bubble]")!;
  const style = getComputedStyle(card);
  const queued = [style.backgroundColor, style.borderColor];
  await act(async () => {
    expect(ref.current!.steerNext(false)).toBe(true);
    for (const transition of card.getAnimations()) transition.currentTime = 1000 / 60;
    expect(style.backgroundColor).not.toBe(queued[0]);
    for (const transition of card.getAnimations()) transition.finish();
  });
  await act(async () => answer.resolve(failure));
  await expect.element(page.getByRole("button", { name: "Send now" })).toBeEnabled();
  for (const transition of card.getAnimations()) transition.finish();
  expect([style.backgroundColor, style.borderColor]).toEqual(queued);
});

it("says which message it is sending when the server is slow", async () => {
  setup();
  const answer = Promise.withResolvers<{ _tag: "Success" }>();
  state.commandResult = answer.promise as never;
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: ["first", "second"].map((name) => ({
      run: { id: RunId.make(`run:${name}`), userMessageId: `message:${name}` },
      text: name,
      attachments: [],
      stopBlocksPromotion: false,
    })),
  };
  await using _ = await renderQueue();
  await page.getByRole("button", { name: "Send now" }).first().click();
  const sending = page.getByRole("button", { name: "Sending" });
  await expect.element(sending).toHaveAttribute("aria-busy", "true");
  await expect.element(page.getByRole("button", { name: "Send now" })).toBeDisabled();
  await expect.element(page.getByRole("status")).toHaveTextContent("Sending queued message 1 of 2");
  answer.resolve({ _tag: "Success" });
  await expect.element(sending).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toBeEmptyDOMElement();
});

function Thread({
  threadId,
  sent,
  following = true,
}: {
  readonly threadId: string;
  readonly sent: boolean;
  readonly following?: boolean;
}) {
  const flightRef = useQueuedFlight(threadId, !sent);
  const viewport = useRef<HTMLDivElement>(null);
  return (
    <div data-t3-surface="canvas">
      <QueuedDeparture
        threadId={threadId}
        queued={sent ? [] : ["message:last"]}
        started={sent ? "message:last" : undefined}
        following={following}
        viewport={() => viewport.current}
        flightRef={flightRef}
      />
      <div ref={viewport} className="messages-timeline-scroll">
        {sent && threadId === baseProps.threadId ? (
          <div data-message-id="message:last" className="km-transcript">
            <div data-user-message-bubble="">
              <div className="user-message-markdown">The last one</div>
            </div>
          </div>
        ) : null}
        {sent ? null : <QueuedRunsControl {...baseProps} flightRef={flightRef} />}
      </div>
      <div data-chat-composer-surface="" />
    </div>
  );
}

it.each([
  ["the thread", baseProps.threadId, true],
  ["another thread", "thread:other", false],
])(
  "carries the last queued message over as the queue goes away in %s",
  async (_, threadId, flies) => {
    setup();
    state.commandResult = { _tag: "Success" };
    state.workflow = {
      activeRun: { id: "run:active" },
      canPromoteToSteer: true,
      queuedRuns: [
        {
          run: { id: RunId.make("run:last"), userMessageId: "message:last" },
          text: "The last one",
          attachments: [],
          stopBlocksPromotion: false,
        },
      ],
    };
    await using screen = await renderUi(<Thread threadId={baseProps.threadId} sent={false} />);
    await page.getByRole("button", { name: "Send now" }).click();
    expect(state.commandCalls).toBe(1);
    await screen.rerender(<Thread threadId={threadId} sent />);
    expect(document.querySelector(".prompt-flight") !== null).toBe(flies);
    await vi.waitFor(() => expect(document.querySelector(".prompt-flight")).toBeNull());
  },
);

it.each([
  ["flies in for a reader at the end", true],
  ["leaves a reader further up alone", false],
])("a queued message that the server starts %s", async (_, following) => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: { id: RunId.make("run:last"), userMessageId: "message:last" },
        text: "The last one",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  const { threadId } = baseProps;
  await using screen = await renderUi(
    <Thread threadId={threadId} sent={false} following={following} />,
  );
  await screen.rerender(<Thread threadId={threadId} sent following={following} />);
  expect(document.querySelector(".prompt-flight") !== null).toBe(following);
  await vi.waitFor(() => expect(document.querySelector(".prompt-flight")).toBeNull());
});

it("keeps Send now in place while the turn takes in the message before it", async () => {
  setup();
  const show = (canPromoteToSteer: boolean, stopBlocksPromotion = false) => {
    state.workflow = {
      activeRun: { id: "run:active" },
      canPromoteToSteer,
      queuedRuns: [
        {
          run: { id: RunId.make("run:next"), userMessageId: "message:next" },
          text: "Then this",
          attachments: [],
          stopBlocksPromotion,
        },
      ],
    };
  };
  show(true);
  await using screen = await renderQueue();
  const button = page.getByRole("button", { name: "Send now" });
  await expect.element(button).toBeEnabled();
  show(false);
  await screen.rerender(<QueuedRunsControl {...baseProps} editBlockedReason="Sending" />);
  await expect.element(button).toBeDisabled();
  show(false, true);
  await screen.rerender(<QueuedRunsControl {...baseProps} />);
  await expect.element(button).not.toBeInTheDocument();
});

it("keeps the newest message in sight when a longer queue folds", async () => {
  setup();
  const show = (names: readonly string[]) => {
    state.workflow = {
      activeRun: { id: "run:active" },
      canPromoteToSteer: false,
      queuedRuns: names.map((name) => ({
        run: { id: RunId.make(`run:${name}`), userMessageId: `message:${name}` },
        text: name,
        attachments: [],
        stopBlocksPromotion: false,
      })),
    };
  };
  const shown = () =>
    [...document.querySelectorAll("[data-thread-queue] ol > li")].map(
      (card) => card.querySelector("[data-queued-message-text]")?.textContent,
    );
  show(["one", "two", "three"]);
  await using screen = await renderQueue();
  expect(shown()).toEqual(["one", "two", "three"]);
  show(["one", "two", "three", "four"]);
  await screen.rerender(<QueuedRunsControl {...baseProps} editBlockedReason="Sending" />);
  await vi.waitFor(() => expect(shown()).toEqual(["one", "four"]));
  await expect.element(page.getByLabelText("Queued message 4 of 4, not sent")).toBeVisible();
  await page.getByRole("button", { name: "Show all 4 queued" }).click();
  expect(shown()).toEqual(["one", "two", "three", "four"]);
  await page.getByRole("button", { name: "Show fewer" }).click();
  await vi.waitFor(() => expect(shown()).toEqual(["one", "four"]));
});

it("settles the queue after removing the fourth message while the timeline updates", async () => {
  setup();
  const queue = (names: string[]) => {
    state.workflow = {
      activeRun: { id: "run:active" },
      canPromoteToSteer: true,
      queuedRuns: names.map((name) => ({
        run: { id: RunId.make(`run:${name}`), userMessageId: `message:${name}` },
        text: `${name} ${"Check the attached screenshot. ".repeat(4)}`,
        attachments: [],
        stopBlocksPromotion: false,
      })),
    };
  };
  const view = () => (
    <div data-testid="viewport" style={{ position: "relative", width: 520 }}>
      <div style={{ position: "relative", height: 48 }}>
        <div style={{ position: "absolute", top: 0, height: 48 }}>
          <div className="messages-timeline-row-frame">
            <div data-timeline-row-id="working">Working</div>
          </div>
        </div>
      </div>
      <QueuedRunsControl {...baseProps} />
    </div>
  );
  const names = ["one", "two", "three"];
  queue([...names, "four"]);
  await using screen = await renderUi(view());
  const viewport = screen.container.querySelector<HTMLElement>('[data-testid="viewport"]')!;
  const stop = createRowGlide(viewport, { isLive: () => true });
  // Wait for layout delivery, not a fixed delay or the end of an animation.
  const timelineMeasured = async () => {
    const measured = vi.fn();
    const observer = new ResizeObserver(measured);
    observer.observe(viewport);
    try {
      await vi.waitFor(() => expect(measured).toHaveBeenCalled());
    } finally {
      observer.disconnect();
    }
  };
  try {
    await timelineMeasured();
    expect(viewport.querySelectorAll("li[data-queued-message-id]")).toHaveLength(2);
    queue(names);
    await screen.rerender(view());
    const cards = [...viewport.querySelectorAll<HTMLElement>("li[data-queued-message-id]")];
    expect(cards).toHaveLength(3);
    const working = viewport.querySelector<HTMLElement>("[data-timeline-row-id]")!;
    // Re-measure while the surviving card is in flight, then keep updating
    // the transcript as the elapsed-time label would after the queue settles.
    const first = cards[0]!;
    const travel = first.getAnimations().find((motion) => motion.id === GLIDE_ID)!;
    travel.pause();
    travel.currentTime = Number(travel.effect!.getTiming().duration) / 2;
    const halfway = first.getBoundingClientRect().top;
    working.textContent = "Working for 1s";
    await timelineMeasured();
    expect(first.getBoundingClientRect().top).toBeCloseTo(halfway, 0);
    travel.finish();
    await Promise.allSettled(cards.flatMap((card) => card.getAnimations().map((a) => a.finished)));
    const atRest = cards.map((card) => ({ card, bounds: card.getBoundingClientRect() }));
    for (let tick = 2; tick <= 5; tick++) {
      working.textContent = `Working for ${tick}s`;
      await timelineMeasured();
      for (const { card, bounds } of atRest) {
        const box = card.getBoundingClientRect();
        expect(box.top).toBe(bounds.top);
        expect(box.height).toBe(bounds.height);
        expect(card.getAnimations().some((a) => a.id === GLIDE_ID)).toBe(false);
      }
    }
    await page.getByRole("button", { name: "Send now" }).first().click();
    await vi.waitFor(() => expect(state.commandCalls).toBe(1));
  } finally {
    stop();
  }
});

it("shows a queued code fragment with its first line's indentation", async () => {
  setup();
  const fragment = "  retries: 3\n  timeout: 30";
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: { id: RunId.make("run:indented"), userMessageId: "message:indented" },
        text: fragment,
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  await using _screen = await renderQueue();

  const bubble = page.getByText("retries: 3", { exact: false });
  await expect.element(bubble).toBeVisible();
  expect(bubble.element().textContent).toBe(fragment);
});

it("blocks queued-message editing while another composer request is active", async () => {
  setup();
  const queuedRunId = RunId.make("run:blocked-edit");
  let editStarted = false;
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: queuedRunId, userMessageId: "message:blocked-edit" },
        text: "Update this queued message",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using _screen = await renderQueue({
    ref,
    editBlockedReason: "Answer the open question first.",
    onEditQueuedRun: () => {
      editStarted = true;
    },
  });

  await expect.element(page.getByRole("button", { name: "Edit queued message" })).toBeDisabled();
  expect(ref.current?.editLatest(false)).toBe(false);
  expect(editStarted).toBe(false);
});
