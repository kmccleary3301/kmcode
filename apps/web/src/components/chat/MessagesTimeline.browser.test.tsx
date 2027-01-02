import { AudioPreview } from "../files/AudioPreview";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { RegistryContext } from "@effect/atom-react";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  ComposerContextId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Subagent,
  DEFAULT_CLIENT_SETTINGS,
} from "@t3tools/contracts";
import { type LegendListRef } from "@legendapp/list/react";
import {
  createRef,
  Profiler,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import * as DateTime from "effect/DateTime";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { observeResize } from "~/lib/observeResize";
import { RevertConfirmHost, openRevertConfirm } from "./ChatOverlayHosts";
import { MessagesTimeline } from "./MessagesTimeline";
import { TimelineMinimap } from "./TimelineMinimap";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { PortalContainerContext } from "../ui/portal-container";
import { ScrollToEndButton } from "./TimelineOverlays";
import { useTimelineFollow } from "./useTimelineFollow";
import { resolveTimelineIsAtEnd } from "./MessagesTimeline.logic";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import {
  type PendingApproval,
  deriveTimelineEntriesFromVisibleTurnItems,
} from "../../session-logic";
import { OpenedMediaTimelineRow } from "./OpenedMediaGallery";
import { thoughtPreviewMarkdown } from "./TimelineWorkEntryRow.logic";
import { wordsHast } from "~/markdown/wordsHast";
import { TimelineRowCtx } from "./timelineRowContext";
import { collectThreadFindRanges } from "./threadFindHighlights";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { rememberTimelinePosition } from "./timelineScrollAnchoring";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";

const environmentQuery = vi.hoisted(() => ({
  error: "Pull request not found" as string | null,
  data: null as unknown,
  titles: null as Atom.Atom<AsyncResult.AsyncResult<Record<ThreadId, string>, never>> | null,
  titleEnvironments: [] as EnvironmentId[],
}));
vi.mock(import("~/state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadTitles: (target) => {
        if (environmentQuery.titles === null)
          return actual.orchestrationEnvironment.threadTitles(target);
        environmentQuery.titleEnvironments.push(target.environmentId);
        return environmentQuery.titles;
      },
    },
  };
});
vi.mock(import("~/state/presentation"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const paired = Atom.make({ connection: { phase: "connected" } });
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationAtom: ((environmentId) =>
        String(environmentId) === "paired-machine"
          ? paired
          : actual.environmentPresentations.presentationAtom(
              environmentId,
            )) as typeof actual.environmentPresentations.presentationAtom,
    },
  };
});
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: environmentQuery.data,
    dataUpdatedAt: 0,
    error: environmentQuery.error,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

const stubbedAsset = vi.hoisted(() => ({ url: "", failed: false }));
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlState: ((...args: Parameters<typeof actual.useAssetUrlState>) =>
      args[1] === null
        ? { _tag: "Loading" }
        : stubbedAsset.failed
          ? { _tag: "Failure" }
          : stubbedAsset.url
            ? { _tag: "Success", url: stubbedAsset.url }
            : actual.useAssetUrlState(...args)) as typeof actual.useAssetUrlState,
    useAssetUrls: ((...args: Parameters<typeof actual.useAssetUrls>) =>
      stubbedAsset.url
        ? args[1].map(() => stubbedAsset.url)
        : actual.useAssetUrls(...args)) as typeof actual.useAssetUrls,
  };
});

const previewAccess = vi.hoisted(() => ({ granted: false }));
vi.mock(import("~/browser/previewRuntime"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewAvailableFor: ((...args) =>
      previewAccess.granted ||
      actual.isPreviewAvailableFor(...args)) as typeof actual.isPreviewAvailableFor,
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readEnvironmentScope: ((...args) =>
      previewAccess.granted ||
      actual.readEnvironmentScope(...args)) as typeof actual.readEnvironmentScope,
  };
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

// The timeline remembers scroll position and open disclosures per thread key,
// so every render gets a fresh thread.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function message(
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
  id = "message-1",
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: { id, createdAt: CREATED_AT, ...entry },
  } as Entry;
}

function v2Item(type: string, fields: Record<string, unknown>) {
  const id = (fields.id as string | undefined) ?? type;
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: "thread-1",
    sourceItemId: id,
    item: {
      id,
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: {},
      type,
      ...fields,
    },
  } as never;
}

async function renderElement(element: ReactElement, options: { router?: false } = {}) {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(element, { container, ...options });
  const buttons = (name: string | RegExp) =>
    [...container.querySelectorAll<HTMLElement>("button, [role=button]")].filter((button) => {
      const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return Object.assign(screen, {
    text: () => container.textContent ?? "",
    buttons,
    button: (name: string | RegExp) => {
      const [match] = buttons(name);
      if (!match) throw new Error(`Missing button: ${String(name)}`);
      return match;
    },
  });
}

function renderTimeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  return renderElement(
    <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
  );
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

function openThreadsAtLastUserMessage(): Disposable {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, openThreadsAtLastUserMessage: true });
  return { [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS) };
}

function setup({ scheduledTasks = [] as ReadonlyArray<{ id: string; title: string }> } = {}) {
  environmentQuery.error = "Pull request not found";
  environmentQuery.data = { tasks: scheduledTasks };
}

const TASK_ID = ScheduledTaskId.make("task-1");
const AUTOMATION_PROMPT = "Triage the inbox\n\nLabel every new issue and close duplicates.";

it.each(["minimal", "minimal-plus", "km", "terminal"] as const)(
  "keeps restart notifications compact with recoverable detail in %s",
  async (transcriptStyle) => {
    const summary = "KM Code restarted and resumed this turn";
    const detail = "Continue from the last checkpoint.\nDo not repeat the previous operation.";
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        v2Item("notification", {
          runId: null,
          source: { kind: "system" },
          summary,
          detail,
          outcome: "updated",
          updatedAt: DateTime.makeUnsafe(CREATED_AT),
        }),
      ],
      optimisticMessages: [],
    });
    await using screen = await renderTimeline(entries, { transcriptStyle });
    const group = screen.getByRole("group", { name: summary });
    await expect.element(group).toBeVisible();
    expect(group.element().getBoundingClientRect().height).toBeLessThanOrEqual(32);
    expect(screen.text()).not.toContain("Continue from the last checkpoint.");
    await click(screen.button("Expand native diagnostic"));
    await expect.element(screen.getByText(/Continue from the last checkpoint/)).toBeVisible();
    await click(screen.button("Collapse native diagnostic"));
    await expect
      .element(screen.getByText(/Continue from the last checkpoint/))
      .not.toBeInTheDocument();
  },
);

it.each([false, true])("reveals only new replies at 16× (reduced motion %s)", async (reduced) => {
  const match = window.matchMedia.bind(window);
  using _motion = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) =>
      query === "(prefers-reduced-motion: reduce)"
        ? match(reduced ? "all" : "not all")
        : match(query),
    );
  const props = { ...baseProps(), isWorking: true, replaySpeed: 16 };
  const history = [
    message("Earlier reply", { role: "assistant" }, "old"),
    message("Next question"),
  ];
  const timeline = (items: Entry[]) => (
    <MessagesTimeline {...props} timelineEntries={items} transcriptStyle="minimal" />
  );
  await using screen = await renderElement(timeline(history));
  await expect.element(screen.getByText("Earlier reply")).toBeVisible();
  const animated = new Set<string>();
  const observer = new MutationObserver(() => {
    for (const word of screen.container.querySelectorAll(".stream-word")) {
      const id = word.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
      if (id) animated.add(id);
    }
  });
  observer.observe(screen.container, { childList: true, subtree: true });
  const text = "The new reply arrives whole and stays visible.";
  const items = [...history, message(text, { role: "assistant" }, "new")];
  await screen.rerender(timeline(items));
  await vi.waitFor(() =>
    expect(
      screen.container.querySelector('[data-message-id="new"] .chat-markdown:not([data-streaming])')
        ?.textContent,
    ).toContain(text),
  );
  expect([...animated]).toEqual(reduced ? [] : ["new"]);
  animated.clear();
  const paragraph = () =>
    screen.container.querySelector('[data-message-id="new"] [data-stream-mdx] p');
  await expect.poll(paragraph).not.toBeNull();
  const completed = paragraph();
  await screen.rerender(timeline([...items, message("One more question", {}, "follow-up")]));
  await expect.element(screen.getByText("One more question")).toBeVisible();
  expect(paragraph()).toBe(completed);
  expect([...animated]).toEqual([]);
  await screen.rerender(
    <MessagesTimeline
      key="reopened"
      {...props}
      timelineEntries={items}
      transcriptStyle="minimal"
    />,
  );
  await expect.element(screen.getByText(text)).toBeVisible();
  observer.disconnect();
  expect([...animated]).toEqual([]);
});

it.each(["minimal", "minimal-plus", "km"] as const)(
  "keeps the outgoing wait in its column in %s",
  async (transcriptStyle) => {
    const runId = RunId.make("wait-inset");
    const props = {
      ...baseProps(),
      transcriptStyle,
      isWorking: true,
      latestRun: { runId, status: "running" as const, startedAt: CREATED_AT, completedAt: null },
    };
    const prompt = message("Check the list", { runId });
    const timeline = (entries: Entry[]) => (
      <MessagesTimeline {...props} timelineEntries={entries} />
    );
    await using screen = await renderElement(timeline([prompt]));
    screen.container.style.setProperty("--t3-content-gutter", "31px");
    const position = (scope: string) =>
      [".step-glyph", "[data-rolling-text]"].map(
        (selector) =>
          screen.container.querySelector(scope + " " + selector)?.getBoundingClientRect().left,
      );
    await expect.element(screen.getByText("Thinking").first()).toBeVisible();
    const before = position('[data-timeline-row-kind="thinking"]');
    expect(before).not.toContain(undefined);
    await screen.rerender(
      timeline([
        prompt,
        message("A first line", { role: "assistant", runId, streaming: true }, "answer"),
      ]),
    );
    await expect.poll(() => position(".timeline-reply-wait")).toEqual(before);
  },
);

it("crossfades a finished agent's mark and detail without fading its name", async () => {
  const props = {
    ...baseProps(),
    transcriptStyle: "minimal" as const,
    isWorking: true,
    runningRunId: RunId.make("run-1"),
  };
  const timeline = (status: string, ids = ["first", "second"]) => (
    <MessagesTimeline
      {...props}
      timelineEntries={ids.map((id) => ({
        id,
        kind: "event",
        createdAt: CREATED_AT,
        projectedItem: v2Item("subagent", {
          id,
          subagentId: id,
          title: id,
          driver: "pi",
          providerInstanceId: "pi",
          origin: "provider_native",
          status: id === "first" ? status : "running",
          childThreadId: null,
          prompt: "Inspect bounds",
          result: status === "completed" ? "All clear" : null,
          updatedAt: DateTime.makeUnsafe(CREATED_AT),
        }),
      }))}
    />
  );
  await using screen = await renderElement(timeline("running"));
  const agent = '[data-subagent-id="first"]';
  const title = () => screen.container.querySelector(agent + " .minimal-agent-title");
  await expect.poll(title).not.toBeNull();
  const initial = title()!;
  const left = initial.getBoundingClientRect().left;
  await screen.rerender(timeline("completed"));
  await expect
    .poll(() => screen.container.querySelectorAll(agent + " .glyph-swap-out").length)
    .toBe(2);
  expect(title()).toBe(initial);
  expect(initial.getBoundingClientRect().left).toBe(left);
  for (let el: Element | null = initial; el && !el.matches(agent); el = el.parentElement) {
    expect(getComputedStyle(el).opacity).toBe("1");
  }
  await screen.rerender(timeline("completed", ["first", "second", "third"]));
  const third = screen.container.querySelector<HTMLElement>('[data-subagent-id="third"]')!;
  const [arrival] = third.getAnimations();
  arrival!.pause();
  // The growing disclosure still crosses the new line in these early frames.
  for (let frame = 0; frame < 10; frame++) {
    arrival!.currentTime = (frame * 1000) / 60;
    expect(getComputedStyle(third).opacity).toBe("0");
    expect(getComputedStyle(initial.closest(agent)!).opacity).toBe("1");
  }
  arrival!.finish();
  expect(getComputedStyle(third).opacity).toBe("1");
});

it("shows a fleeting thought once as a closed step, even as the next one starts", async () => {
  const runId = RunId.make("brief-reasoning");
  const props = {
    ...baseProps(),
    isWorking: true,
    transcriptStyle: "minimal" as const,
    latestRun: { runId, status: "running" as const, startedAt: CREATED_AT, completedAt: null },
  };
  const prompt = message("Check the list", { runId });
  const thought = (toolLifecycleStatus: "inProgress" | "completed") =>
    work("brief", {
      runId,
      itemType: "reasoning",
      tone: "thinking",
      label: "Thought",
      detail: "Compare row heights.",
      toolLifecycleStatus,
    });
  const timeline = (...steps: Entry[]) => (
    <MessagesTimeline {...props} timelineEntries={[prompt, ...steps]} />
  );
  await using screen = await renderElement(timeline());
  await expect.element(screen.getByText("Check the list")).toBeVisible();
  await screen.rerender(timeline(thought("inProgress")));
  expect(screen.container.querySelector(".cursor-thinking-scroller")).toBeNull();
  const read = work("read", {
    runId,
    itemType: "command_execution",
    label: "Ran command",
    command: "ls",
    toolLifecycleStatus: "inProgress",
  });
  await screen.rerender(timeline(thought("completed"), read));
  const summary = screen.getByRole("button", { name: "Compare row heights." });
  await expect.element(summary).toBeVisible();
  const line = summary.element();
  await screen.rerender(
    timeline(
      thought("completed"),
      read,
      work("next", {
        runId,
        itemType: "reasoning",
        tone: "thinking",
        label: "Thought",
        detail: "Check widths.",
        toolLifecycleStatus: "inProgress",
      }),
    ),
  );
  expect(summary.element()).toBe(line);
  expect(screen.container.querySelector(".cursor-thinking-scroller")).toBeNull();
});

it("keeps a thought on screen as it ends and folds", async () => {
  const runId = RunId.make("run-thinking");
  const props = {
    ...baseProps(),
    isWorking: true,
    transcriptStyle: "minimal" as const,
    latestRun: { runId, status: "running" as const, startedAt: CREATED_AT, completedAt: null },
  };
  const reasoning = (id: string, detail: string, toolLifecycleStatus: "inProgress" | "completed") =>
    work(id, {
      runId,
      itemType: "reasoning",
      tone: "thinking",
      label: "Thought",
      detail,
      toolLifecycleStatus,
    });
  const detail = "The rows stutter when long messages stream.";
  const thought = (toolLifecycleStatus: "inProgress" | "completed") => [
    message("Look into it", { runId }),
    reasoning("thought-1", detail, toolLifecycleStatus),
  ];
  await using screen = await renderElement(
    <MessagesTimeline {...props} timelineEntries={thought("inProgress")} />,
  );
  await expect.element(screen.getByRole("button", { name: "Thinking" })).toBeVisible();
  const liveHeading = screen.getByRole("button", { name: "Thinking" }).element();
  const trace = () => screen.container.querySelector(".cursor-thinking-scroller .chat-markdown");
  const liveTrace = trace();
  expect(liveTrace).not.toBeNull();
  const next = work("command-1", {
    runId,
    itemType: "command_execution",
    label: "Ran command",
    command: "pnpm test",
    toolLifecycleStatus: "inProgress",
  });
  await screen.rerender(
    <MessagesTimeline {...props} timelineEntries={[...thought("completed"), next]} />,
  );
  const heading = screen.getByRole("button", { name: "Thought" });
  await expect.element(heading).toBeInTheDocument();
  expect(heading.element()).toBe(liveHeading);
  expect(trace()).toBe(liveTrace);
  expect(heading.element().closest(".step-row-enter")).toBeNull();
  expect(heading.element().querySelector(".roll-out")?.getAttribute("data-from")).toBe("Thinking");

  const empty = reasoning("thought-2", "", "inProgress");
  await screen.rerender(
    <MessagesTimeline {...props} timelineEntries={[...thought("completed"), next, empty]} />,
  );
  expect(trace()).toBe(liveTrace);
  const later = reasoning("thought-2", "The list measures twice.", "inProgress");
  await screen.rerender(
    <MessagesTimeline {...props} timelineEntries={[...thought("completed"), next, later]} />,
  );
  const line = screen.getByRole("button", { name: detail });
  await expect.element(line).toBeInTheDocument();
  expect(line.element().closest(".step-row-enter")).toBeNull();
  expect(line.element().querySelector(".roll-out")?.getAttribute("data-from")).toBe("Thought");
  const incoming = screen.getByRole("button", { name: "Thinking" });
  await expect.element(incoming).toBeInTheDocument();
  expect(incoming.element().closest(".step-row-enter")).not.toBeNull();
  const current = incoming.element();
  const more = reasoning("thought-2", "The list measures twice. Check layout.", "inProgress");
  await screen.rerender(
    <MessagesTimeline {...props} timelineEntries={[...thought("completed"), next, more]} />,
  );
  expect(incoming.element()).toBe(current);
});

it("keeps historical OMP answers and hides adjacent setWidget terminal prompts", async () => {
  const runId = RunId.make("omp-historical-run");
  const updatedAt = DateTime.makeUnsafe(CREATED_AT);
  const assistantMessage = (id: string, text: string, phase?: "final_answer") =>
    v2Item("assistant_message", {
      id,
      messageId: MessageId.make(id),
      runId,
      text,
      status: "completed",
      streaming: false,
      delivery: null,
      updatedAt,
      ...(phase === undefined ? {} : { phase }),
    });
  const command = (id: string) =>
    v2Item("command_execution", {
      id,
      runId,
      input: `echo ${id}`,
      output: `private output ${id}`,
      status: "completed",
      updatedAt,
    });
  const widgetNotice = (id: string, noticeRunId: RunId | null = runId) =>
    v2Item("system_notice", {
      id,
      runId: noticeRunId,
      message: `Legacy widget notice ${id}`,
      level: "info",
      updatedAt,
      nativeTerminalFallback: {
        runtime: "omp",
        providerInstanceId: "omp",
        feature: "setWidget",
      },
    });

  const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      v2Item("user_message", {
        id: "omp-prompt",
        messageId: MessageId.make("omp-prompt"),
        runId,
        text: "Inspect this change",
        inputIntent: "turn_start",
        updatedAt,
      }),
      assistantMessage("unpaired-update", "Unpaired update"),
      command("between-update-and-notice"),
      widgetNotice("nonadjacent-widget"),
      assistantMessage("wrong-run-answer", "Wrong-run answer"),
      widgetNotice("other-run-widget", RunId.make("other-omp-run")),
      command("hidden-tool-1"),
      assistantMessage("legacy-answer-1", "Legacy answer one"),
      widgetNotice("legacy-widget-1"),
      command("hidden-tool-2"),
      assistantMessage("legacy-answer-2", "Legacy answer two"),
      widgetNotice("legacy-widget-2"),
      command("hidden-tool-3"),
      assistantMessage("legacy-answer-3", "Legacy answer three"),
      widgetNotice("legacy-widget-3"),
      command("hidden-tool-4"),
      assistantMessage("legacy-answer-4", "Legacy answer four"),
      widgetNotice("legacy-widget-4"),
      assistantMessage("explicit-final-answer", "Explicit final answer", "final_answer"),
      v2Item("system_notice", {
        id: "legitimate-terminal-notice",
        runId: null,
        message: "A native terminal session is available.",
        level: "info",
        updatedAt,
        nativeTerminalFallback: {
          runtime: "omp",
          providerInstanceId: "omp",
          feature: "setTitle",
        },
      }),
    ],
    optimisticMessages: [],
  });

  await using screen = await renderTimeline(timelineEntries, {
    transcriptStyle: "minimal",
    onOpenNativeTerminal: () => {},
  });

  for (const text of [
    "Legacy answer one",
    "Legacy answer two",
    "Legacy answer three",
    "Legacy answer four",
    "Explicit final answer",
    "A native terminal session is available.",
  ]) {
    expect(screen.text()).toContain(text);
  }
  for (const text of [
    "Unpaired update",
    "Wrong-run answer",
    "Legacy widget notice",
    "private output",
  ]) {
    expect(screen.text()).not.toContain(text);
  }
  expect(screen.buttons("Open in terminal")).toHaveLength(1);
});

it("shows native IRC attribution, background job details and a quiet warning", async () => {
  const notice = (id: string, message: string, extra: Record<string, unknown>) =>
    work(id, {
      tone: "info",
      label: message,
      itemType: "system_notice",
      projectedItem: v2Item("system_notice", {
        id,
        runId: null,
        message,
        updatedAt: DateTime.makeUnsafe(CREATED_AT),
        ...extra,
      }),
    });
  await using screen = await renderTimeline(
    [
      notice("irc", "Ready to review", { irc: { from: "Reviewer", to: "Author" } }),
      notice(
        "incoming",
        "<irc>\nIncoming IRC message from agent `PhoneParity`:\n\nChecked the layout.\n\nThe `input` is aligned.\n</irc>",
        { level: "warning" },
      ),
      notice("job", "Finished", {
        jobCompletion: {
          jobId: "task-17",
          type: "shell",
          label: "Build package",
          status: "completed",
          durationMs: 3000,
        },
      }),
      notice("warning", "Check permissions", { level: "warning" }),
    ],
    { transcriptStyle: "minimal" },
  );
  await expect
    .element(screen.getByRole("group", { name: "IRC message from Reviewer to Author" }))
    .toBeVisible();
  expect(screen.text()).toContain("Ready to review");
  const incoming = screen.getByRole("button", { name: /PhoneParity.*Checked the layout/ });
  await expect.element(incoming).toHaveAttribute("aria-expanded", "false");
  incoming.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(incoming).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("input", { exact: true })).toBeVisible();
  expect(screen.text()).not.toContain("<irc>");
  expect(screen.text()).not.toContain("Incoming IRC");
  await userEvent.keyboard(" ");
  await expect.element(incoming).toHaveAttribute("aria-expanded", "false");
  expect(screen.text()).toContain("task-17");
  expect(screen.text()).not.toContain("Build package");
  await click(screen.button("Show background job details"));
  await expect.element(screen.getByText(/Build package/)).toBeVisible();
  expect(
    screen
      .getByRole("group", { name: "Warning native diagnostic" })
      .element()
      .getBoundingClientRect().height,
  ).toBeLessThanOrEqual(32);
});

it.each([
  ["running", '└ Reading {"path":"parser.ts"}'],
  ["completed", "237ms"],
] as const)("shows a native subagent's %s activity", async (status, expected) => {
  const task: Entry = {
    id: "native-task",
    kind: "event",
    createdAt: CREATED_AT,
    projectedItem: v2Item("subagent", {
      id: "native-task",
      subagentId: "native-task",
      title: "Inspect parser",
      driver: "pi",
      providerInstanceId: "pi",
      origin: "provider_native",
      status,
      childThreadId: null,
      prompt: "Check parser bounds",
      result: null,
      liveContent: { kind: "tool", text: 'read {"path":"parser.ts"}' },
      startedAt: DateTime.makeUnsafe(CREATED_AT),
      completedAt:
        status === "completed" ? DateTime.makeUnsafe(Date.parse(CREATED_AT) + 237) : null,
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    }),
  };
  await using screen = await renderTimeline([task], {
    transcriptStyle: "terminal",
    isWorking: status === "running",
  });
  await expect.element(screen.getByText(expected, { exact: true })).toBeVisible();
});

it.each(["minimal", "minimal-plus", "km", "terminal"] as const)(
  "renders live task progress and discloses the inline transcript in %s",
  async (transcriptStyle) => {
    const task: Entry = {
      id: "task",
      kind: "event",
      createdAt: CREATED_AT,
      projectedItem: v2Item("subagent", {
        id: "task",
        subagentId: "task",
        title: "Inspect parser",
        driver: "codex",
        providerInstanceId: "codex",
        origin: "app_owned",
        status: "running",
        childThreadId: "child",
        prompt: "Check the parser for overflow",
        result: null,
        liveContent: { kind: "tool", text: "read parser.ts" },
        updatedAt: DateTime.makeUnsafe(CREATED_AT),
      }),
    };
    await using screen = await renderTimeline([task], {
      transcriptStyle,
      isWorking: true,
      runningRunId: RunId.make("run-1"),
    });
    await expect.element(screen.getByRole("button", { name: "Open Inspect parser" })).toBeVisible();
    if (transcriptStyle === "minimal") {
      expect(screen.text()).not.toContain("Check the parser for overflow");
      await click(screen.button("Show details for Inspect parser"));
    }
    await expect.element(screen.getByText("Check the parser for overflow")).toBeVisible();
    const code = screen.container.querySelector("[data-subagent-live-content] code");
    expect(code?.textContent).toBe("read parser.ts");
    await click(screen.button("Hide details for Inspect parser"));
    await expect.element(screen.getByText("Check the parser for overflow")).not.toBeInTheDocument();
  },
);

it.each(["minimal", "minimal-plus", "km", "terminal"] as const)(
  "presents the running command with %s disclosure and layout",
  async (transcriptStyle) => {
    const runId = RunId.make("command-run");
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        v2Item("command_execution", {
          id: "running-command",
          runId,
          status: "running",
          input: "echo testing",
          output: "command output",
          updatedAt: DateTime.makeUnsafe(CREATED_AT),
        }),
      ],
      optimisticMessages: [],
    });
    await using screen = await renderTimeline(entries, {
      isWorking: true,
      transcriptStyle,
      runningRunId: runId,
      activeTurnStartedAt: CREATED_AT,
    });
    const card = await vi.waitFor(() => {
      const node = screen.container.querySelector('[data-t3-part="tool-output"]');
      if (!node) throw new Error("Missing command output card");
      return node;
    });
    if (transcriptStyle === "terminal") {
      expect(screen.container.querySelector('[data-timeline-row-kind="work-live"]')).toBeNull();
      expect(card.querySelector(".tool-header-disclosure")).toBeNull();
      expect(getComputedStyle(card).fontFamily).toMatch(/mono/i);
      expect(card.textContent).toContain("echo testing");
    } else {
      const toggle = card.querySelector<HTMLButtonElement>(".tool-header-disclosure");
      expect(toggle?.getAttribute("aria-expanded")).toBe(String(transcriptStyle !== "minimal"));
      if (toggle && transcriptStyle === "minimal") await click(toggle);
      await vi.waitFor(() => expect(card.textContent).toContain("command output"));
    }
  },
);

it("keeps streamed command output inset from the divider and frame when scrolling", async () => {
  const previous = { data: environmentQuery.data, error: environmentQuery.error };
  onTestFinished(() => {
    Object.assign(environmentQuery, previous);
  });
  environmentQuery.error = null;
  environmentQuery.data = {
    output: {
      text: `${"output line\n".repeat(48)}${"long-path/".repeat(20)}results.log`,
      truncated: false,
    },
    running: true,
  };
  const runId = RunId.make("streaming-command");
  const entries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      v2Item("command_execution", {
        runId,
        status: "running",
        input: "cat results.log",
        updatedAt: DateTime.makeUnsafe(CREATED_AT),
      }),
    ],
    optimisticMessages: [],
  });
  await using screen = await renderTimeline(entries, {
    isWorking: true,
    transcriptStyle: "terminal",
    runningRunId: runId,
    turnItemSource: {
      detail: () => Atom.make(AsyncResult.initial()),
      commandOutput: () => Atom.make(AsyncResult.initial()),
    },
  });
  const output = screen.getByRole("region", { name: "Output", exact: true });
  await expect.element(output).toBeVisible();
  const section = output.element();
  const scrollers = Array.from(section.querySelectorAll("div")).filter(
    (node) => node.scrollHeight > node.clientHeight && getComputedStyle(node).overflowY === "auto",
  );
  expect(scrollers).toHaveLength(1);
  const [scroll] = scrollers;
  const divider = section.querySelector(".omp-pane-divider");
  if (!scroll || !divider) throw new Error("Missing command output viewport or divider");
  expect(scroll.textContent).toContain("results.log");
  expect(scroll.scrollWidth).toBe(scroll.clientWidth);
  scroll.scrollTop = scroll.scrollHeight / 2;
  const bounds = section.getBoundingClientRect();
  const viewport = scroll.getBoundingClientRect();
  expect(viewport.left - bounds.left).toBeGreaterThanOrEqual(10);
  expect(bounds.right - viewport.right).toBeGreaterThanOrEqual(10);
  expect(viewport.top - divider.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(6);
  expect(bounds.bottom - viewport.bottom).toBeGreaterThanOrEqual(6);
});

it("renders a terminal waiting indicator without the mascot", async () => {
  await using screen = await renderTimeline([message("Review")], {
    isWorking: true,
    awaitingUser: "input",
    transcriptStyle: "terminal",
    activeTurnStartedAt: CREATED_AT,
  });
  await expect.element(screen.getByText(/Waiting for input/)).toBeVisible();
  const status = screen.container.querySelector('[data-t3-part="timeline-status"]');
  expect(status?.querySelector("img")).toBeNull();
  expect(status?.querySelector("[data-terminal-spinner]")).toBeTruthy();
});

it("stamps a preview transcript style on the timeline root", async () => {
  await using screen = await renderTimeline([message("A sample prompt")], {
    transcriptStyle: "terminal",
  });
  expect(
    screen.container
      .querySelector("[data-transcript-style]")
      ?.getAttribute("data-transcript-style"),
  ).toBe("terminal");
});

it("opens Edit on the first destination prompt and only offers a conversation rewind", async () => {
  const props = baseProps();
  const runs = ["failed", "destination", "later"].map((id) => RunId.make(id));
  const entries = runs.map((runId) => message(runId, { runId, inputIntent: "turn_start" }, runId));
  const onConfirm = vi.fn();
  const capturedAt = DateTime.makeUnsafe(CREATED_AT);
  const projection = {
    checkpointScopes: [],
    checkpoints: [
      {
        id: CheckpointId.make("before-destination"),
        scopeId: CheckpointScopeId.make("root"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: NodeId.make("destination"),
        parentCheckpointId: null,
        ordinalWithinScope: 1,
        appRunOrdinal: null,
        ref: CheckpointRef.make("refs/t3/baseline"),
        status: "ready" as const,
        files: [],
        capturedAt,
        conversationOnly: true as const,
      },
    ],
  };
  await using screen = await renderElement(
    <RegistryContext value={appAtomRegistry}>
      <MessagesTimeline
        {...props}
        timelineEntries={entries}
        supportsConversationRollback
        availableRevertTurnCounts={new Map(runs.map((id, index) => [id, index + 1]))}
        onRevertToTurnCount={(turnCount, messageId) =>
          openRevertConfirm(props.routeThreadKey, { turnCount, messageId })
        }
      />
      <RevertConfirmHost
        threadKey={props.routeThreadKey}
        environmentId={ENVIRONMENT_ID}
        projection={projection}
        worktreePath="/worktree"
        taskFolderPath={null}
        onConfirm={onConfirm}
      />
    </RegistryContext>,
  );
  const edits = screen.getByRole("button", { name: "Edit from here" });
  await expect.element(edits.nth(1)).toBeEnabled();
  await edits.first().click();
  await expect.element(page.getByRole("button", { name: "Revert files too" })).toBeDisabled();
  await page.getByRole("button", { name: "Revert and keep changes" }).click();
  expect(onConfirm).toHaveBeenCalledWith(1, MessageId.make("destination"), false);
});

// Legend pads the scroll range for a moment while it moves past the old end, so scrollHeight
// overstates how far the end is.
function distanceFromContentEnd(viewport: HTMLElement) {
  const end = viewport.querySelector("[data-timeline-end-space]")!;
  return Math.round(end.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom);
}

describe("MessagesTimeline work rows", () => {
  it("stays at the end when a shorter question reveals an unmeasured earlier reply", async () => {
    setup();
    const props = baseProps();
    const runId = RunId.make("active");
    const entries = [
      ...Array.from({ length: 12 }, (_, i) => message(`Old prompt ${i}.`, {}, `older-${i}`)),
      message("Run the checks.", {}, "earlier-prompt"),
      message("Previous result.\n\n".repeat(36), { role: "assistant" }, "earlier-reply"),
      message("Start another run.", { runId }, "prompt"),
      ...Array.from({ length: 19 }, (_, i) =>
        message(`Checking ${i}.`, { role: "assistant", runId }, `check-${i}`),
      ),
      work("question", {
        runId,
        label: "Input requested",
        itemType: "user_input_request",
        tone: "tool",
      }),
      message("Still working.", { role: "assistant", runId }, "last"),
    ];
    const initialInset = 540;
    const shrunkInset = 20;
    const timeline = (inset: number) => (
      <div style={{ height: 748, width: 900, display: "flex", flexDirection: "column" }}>
        <MessagesTimeline
          {...props}
          timelineEntries={entries}
          isWorking
          runningRunId={runId}
          awaitingUser="input"
          contentInsetEndAdjustment={inset}
        />
      </div>
    );
    await using screen = await render(timeline(initialInset));
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distance = () => distanceFromContentEnd(viewport);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Still working.");
      expect(viewport.scrollTop).toBeGreaterThan(0);
      expect(distance()).toBeLessThanOrEqual(1);
    });
    expect(viewport.textContent).not.toContain("Previous result.");
    const shortfalls: number[] = [];
    // Scroll events dispatch a frame late, so one can read the content after the revealed reply
    // grew it but before Legend pins the end. Skip the two positions that were the end when set:
    // the initial pin, and the browser's clamp when the shrinking inset shortens the content.
    const settledScrollTop = viewport.scrollTop;
    const clampedScrollTop = settledScrollTop - (initialInset - shrunkInset);
    viewport.addEventListener("scroll", () => {
      const top = viewport.scrollTop;
      if (top !== settledScrollTop && top !== clampedScrollTop) shortfalls.push(distance());
    });

    await screen.rerender(timeline(shrunkInset));
    await vi.waitFor(() => {
      expect(viewport.textContent).toContain("Previous result.");
      expect(shortfalls.length).toBeGreaterThan(0);
      expect(distance()).toBeLessThanOrEqual(1);
    });
    expect(Math.max(...shortfalls)).toBeLessThanOrEqual(1);
  });

  it.each([
    { targetEnvironment: ENVIRONMENT_ID, href: `/${ENVIRONMENT_ID}/older-thread`, refresh: true },
    {
      targetEnvironment: "linked-machine",
      href: `/linked/${ENVIRONMENT_ID}/linked-machine/older-thread`,
      refresh: false,
    },
  ])(
    "links a thread read using its recorded title and environment",
    async ({ targetEnvironment, href, refresh }) => {
      setup();
      const titles = Atom.make<AsyncResult.AsyncResult<Record<ThreadId, string>, never>>(
        AsyncResult.initial(),
      );
      const registry = AtomRegistry.make();
      using _registry = { [Symbol.dispose]: () => registry.dispose() };
      environmentQuery.titles = titles;
      environmentQuery.titleEnvironments = [];
      onTestFinished(() => {
        environmentQuery.titles = null;
      });
      const projectedItem = v2Item("dynamic_tool", {
        runId: null,
        toolName: "mcp__t3-code__t3_thread_read",
        input: { threadId: "older-thread" },
        output: {
          thread: {
            threadId: "older-thread",
            title: "Recorded title",
            link: `[Recorded title](t3-thread://v2/${targetEnvironment}/older-thread)`,
          },
        },
        outputOmitted: true,
        updatedAt: DateTime.makeUnsafe(CREATED_AT),
      });
      const entries = deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [projectedItem],
        optimisticMessages: [],
      });
      const props = baseProps();
      await using screen = await renderElement(
        <RegistryContext value={registry}>
          <MessagesTimeline {...props} timelineEntries={entries} />
        </RegistryContext>,
      );
      await expect
        .element(screen.getByRole("link", { name: "Recorded title" }))
        .toHaveAttribute("href", href);
      if (refresh) {
        expect(new Set(environmentQuery.titleEnvironments)).toEqual(new Set([targetEnvironment]));
        await act(() =>
          registry.set(
            titles,
            AsyncResult.success({ [ThreadId.make("older-thread")]: "Current title" }),
          ),
        );
        await expect
          .element(screen.getByRole("link", { name: "Current title" }))
          .toHaveAttribute("href", href);
      } else {
        expect(environmentQuery.titleEnvironments).toEqual([]);
      }
    },
  );

  it("holds a heading opened at the bottom of a streaming turn", async () => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const entries = [
      ...Array.from({ length: 12 }, (_, index) =>
        message(`Earlier context ${index}`, {}, `context-${index}`),
      ),
      message("Progress details\n\n".repeat(1), { role: "assistant", runId }, "progress"),
      work("work-step", { runId, label: "Ran check", tone: "tool" }),
      message("Done", { role: "assistant", runId }, "final"),
    ];
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const heading = screen.getByRole("button", { name: /^Worked for/ });
    await expect.element(heading).toHaveStyle({ pointerEvents: "auto" });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    await vi.waitFor(() => {
      expect(distanceFromEnd()).toBeLessThan(2);
      expect(props.listRef.current?.getState().isFollowingEnd).toBe(true);
    });
    const headingRect = heading.element().getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    expect(headingRect.top).toBeGreaterThanOrEqual(viewportRect.top);
    expect(headingRect.bottom).toBeLessThanOrEqual(viewportRect.bottom);
    await heading.click();
    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[
          ...entries,
          message("Streamed reply\n\n".repeat(40), { role: "assistant", runId }, "streamed"),
        ]}
      />,
    );
    await vi.waitFor(() => expect(distanceFromEnd()).toBeGreaterThan(400));
    expect(heading.element().getBoundingClientRect().top).toBeCloseTo(headingRect.top, 0);
    expect(props.listRef.current?.getState().isFollowingEnd).toBe(false);
  });

  it("pins the live end immediately when the timeline narrows or shrinks during a turn", async () => {
    const props = { ...baseProps(), isWorking: true };
    const runId = RunId.make("live-run");
    const container = document.createElement("div");
    container.style.cssText =
      "height: min(600px, 100vh); width: 900px; display: flex; flex-direction: column;";
    const wrappedParagraph =
      "Narrowing the chat column during an active turn rewraps every mounted paragraph onto more lines and pushes the latest output below the viewport unless end pinning snaps instead of smooth scrolling. ".repeat(
        8,
      );
    const reply = (id: string) =>
      message(`${wrappedParagraph}\n\n${wrappedParagraph}`, { role: "assistant", runId }, id);
    const entries = [
      ...Array.from({ length: 6 }, (_, index) =>
        message(`Earlier context ${index}: ${wrappedParagraph}`, {}, `context-${index}`),
      ),
      reply("progress"),
    ];
    // The app shell subscribes to the shared resize observer before any list mounts, so it is
    // notified before Legend measures the resized viewport and rewrapped rows.
    const shell = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => shell.remove());
    onTestFinished(observeResize(shell, () => {}));
    await using screen = await render(<MessagesTimeline {...props} timelineEntries={entries} />, {
      container,
    });
    const viewport = props.listRef.current!.getScrollableNode()!;
    const distanceFromEnd = () => distanceFromContentEnd(viewport);
    await vi.waitFor(() => expect(distanceFromEnd()).toBeLessThan(2));
    using scrollTo = vi.spyOn(viewport, "scrollTo");
    const pinnedEnd = () =>
      vi.waitFor(() => {
        expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: "instant" }));
        expect(distanceFromEnd()).toBeLessThan(2);
      });

    // Read after Legend's resize observers and their microtasks, before the frame paints.
    const distanceAfterResize = (change: () => void) =>
      new Promise<number>((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve(distanceFromEnd());
        });
        observer.observe(viewport);
        change();
      });

    // Pin streamed growth, then narrow the viewport.
    await screen.rerender(
      <MessagesTimeline {...props} timelineEntries={[...entries, reply("first")]} />,
    );
    await pinnedEnd();
    expect(
      await distanceAfterResize(() => {
        container.style.width = "380px";
      }),
    ).toBeLessThan(2);
    await pinnedEnd();

    await screen.rerender(
      <MessagesTimeline
        {...props}
        timelineEntries={[...entries, reply("first"), reply("second")]}
      />,
    );
    await pinnedEnd();

    // Shrinking height (terminal drawer) pins immediately, including concurrent row growth
    // and while scrollToOffset temporarily clears Legend's isFollowingEnd.
    const newestRow = viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]");
    const lastRow = newestRow[newestRow.length - 1]!;
    expect(
      await distanceAfterResize(() => {
        lastRow.style.paddingBottom = "180px";
        container.style.height = "300px";
      }),
    ).toBeLessThan(2);
    expect(
      await distanceAfterResize(() => {
        void props.listRef.current!.scrollToOffset({
          offset: viewport.scrollHeight - viewport.clientHeight,
          animated: false,
        });
        expect(props.listRef.current!.getState().isFollowingEnd).toBe(false);
        container.style.width = "320px";
      }),
    ).toBeLessThan(2);

    // A reader scrolled up in history is never pulled back to the end on resize.
    viewport.scrollTop = 0;
    await vi.waitFor(() => expect(props.listRef.current!.getState().isFollowingEnd).toBe(false));
    scrollTo.mockClear();
    expect(
      await distanceAfterResize(() => {
        container.style.width = "640px";
      }),
    ).toBeGreaterThan(500);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it.each(["delegated", "legacy", "missing"] as const)(
    "uses the reported task for %s completion notifications",
    async (source) => {
      setup();
      const now = DateTime.makeUnsafe(CREATED_AT);
      const childThreadId = ThreadId.make("shared-child");
      const task = (
        id: string,
        status: OrchestrationV2Subagent["status"],
        result: string,
      ): OrchestrationV2Subagent => ({
        id: NodeId.make(id),
        threadId: ThreadId.make("thread-1"),
        runId: null,
        parentNodeId: NodeId.make("parent-root"),
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Simplify delivery",
        title: "Simplify delivery",
        model: null,
        status,
        result,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      const tasks = [
        task("original", "interrupted", "Old interrupted progress"),
        task("continued", "completed", "Final implementation report"),
        task(
          "follow-up",
          "completed",
          "## Follow-up\n**Result:** `#` starts a comment in <Config>",
        ),
      ];
      using _threadAtom = vi.spyOn(environmentThreadDetails, "threadAtom").mockReturnValue(
        Atom.make({
          projection: { subagents: tasks, turnItems: [], visibleTurnItems: [] },
        }) as never,
      );
      const onOpenThread = vi.fn();
      await using screen = await renderTimeline(
        (source === "delegated" ? ["continued", "follow-up"] : [source]).map((id) =>
          work(`notification-${id}`, {
            label: "Notification fallback",
            tone: "info",
            itemType: "notification",
            projectedItem: v2Item("notification", {
              id: `notification-${id}`,
              source:
                source === "legacy"
                  ? { kind: "subagent", childThreadId }
                  : { kind: "delegated_task", childThreadId, taskIds: [NodeId.make(id)] },
              outcome: "completed",
              summary: "Notification fallback",
            }),
          }),
        ),
        { onOpenThread },
      );
      // The line says whose work it was. The answer is there once it is opened.
      for (const line of screen.buttons(/^Finished/)) await click(line);
      if (source === "delegated") {
        await vi.waitFor(() => expect(screen.text()).toContain("Final implementation report"));
        // A result is Markdown, and text that is not syntax stays.
        await vi.waitFor(() => expect(screen.text()).toMatch(/# starts a comment in <Config>/));
        expect(screen.text()).not.toContain("Old interrupted progress");
        await click(screen.buttons("Open thread")[0]!);
        // A subagent's card says how it was clicked, so it opens beside the thread or in its place.
        expect(onOpenThread).toHaveBeenCalledWith(childThreadId, undefined, "primary");
      } else if (source === "legacy") {
        await vi.waitFor(() => expect(screen.text()).toContain("Old interrupted progress"));
      } else {
        expect(screen.text()).toContain("Notification fallback");
        expect(screen.text()).not.toContain("Old interrupted progress");
      }
    },
  );

  it("reveals only agents inside the card that offers Show more", async () => {
    setup();
    const child = (id: string, providerTurnId: string, status = "running"): Entry => ({
      id,
      kind: "event",
      createdAt: CREATED_AT,
      projectedItem: v2Item("subagent", {
        id,
        subagentId: id,
        title: id,
        providerTurnId,
        origin: "provider_native",
        driver: "pi",
        providerInstanceId: "pi",
        status,
        prompt: `Inspect ${id}`,
        childThreadId: null,
        result: null,
        updatedAt: DateTime.makeUnsafe(CREATED_AT),
      }),
    });
    await using screen = await renderTimeline(
      [
        child("a", "first", "completed"),
        child("b", "first", "completed"),
        child("c", "first"),
        child("d", "first"),
        child("e", "first"),
        child("failure", "first", "failed"),
        child("Watched video disclosures", "second"),
      ],
      { isWorking: true, runningRunId: RunId.make("run-1"), transcriptStyle: "minimal" },
    );
    const cards = screen.container.querySelectorAll<HTMLElement>("[data-subagent-task-tracker]");
    expect(cards).toHaveLength(2);
    const height = () => cards[0]!.getBoundingClientRect().height;
    const ids = (card: HTMLElement) =>
      [...card.querySelectorAll<HTMLElement>("[data-subagent-id]")].map(
        (row) => row.dataset.subagentId,
      );
    const preview = ["c", "d", "e", "failure"];
    await expect.poll(() => ids(cards[0]!)).toEqual(preview);
    expect(ids(cards[1]!)).toEqual(["Watched video disclosures"]);
    expect(cards[1]!.textContent).not.toMatch(/Show (?:less|\d+ more)/);
    const initialHeight = height();
    await screen.getByRole("button", { name: "Show 2 more" }).click();
    await expect.poll(() => ids(cards[0]!)).toEqual(["a", "b", ...preview]);
    await expect.poll(height).toBeGreaterThan(initialHeight);
    await screen.getByRole("button", { name: "Show less" }).click();
    await expect.poll(() => ids(cards[0]!)).toEqual(preview);
    await expect.poll(height).toBe(initialHeight);
    expect(ids(cards[1]!)).toEqual(["Watched video disclosures"]);
  });

  it("keeps the work disclosure per thread when a fork shares its agents", async () => {
    setup();
    using _threadAtom = vi
      .spyOn(environmentThreadDetails, "threadAtom")
      .mockReturnValue(Atom.make({ projection: { subagents: [] } }) as never);
    const subagent = (id: string) =>
      ({
        id,
        kind: "event",
        createdAt: CREATED_AT,
        projectedItem: v2Item("subagent", {
          id,
          status: "running",
          subagentId: id,
          origin: "app_owned",
          driver: "codex",
          providerInstanceId: "codex",
          childThreadId: `${id}-thread`,
          prompt: `Inspect ${id}`,
          result: null,
        }),
      }) as Entry;
    const props = baseProps();
    const parent = props.routeThreadKey;
    const fork = `${parent}-fork`;
    const timeline = (routeThreadKey: string) => (
      <MessagesTimeline
        {...props}
        routeThreadKey={routeThreadKey}
        isWorking
        runningRunId={RunId.make("run-1")}
        timelineEntries={[
          subagent("child-a"),
          subagent("child-b"),
          subagent("child-c"),
          subagent("child-d"),
        ]}
      />
    );
    await using screen = await renderElement(timeline(parent));
    const work = screen.getByRole("button", { name: /Working/ });
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(3));
    await screen.getByRole("button", { name: "Show 1 more" }).click();
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(4));
    await screen.getByRole("button", { name: "Show less" }).click();
    await vi.waitFor(() => expect(screen.buttons("Open Subagent")).toHaveLength(3));
    await work.click();
    await expect.element(work).toHaveAttribute("aria-expanded", "false");
    await vi.waitFor(() => {
      expect(screen.text()).toContain("4 active agents");
      expect(screen.buttons("Open Subagent")).toHaveLength(0);
    });

    await screen.rerender(timeline(fork));
    await expect.element(work).toHaveAttribute("aria-expanded", "true");

    await screen.rerender(timeline(parent));
    await expect.element(work).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps fetched file reads syntax-highlighted in a scrollable pane", async () => {
    setup();
    const path = "/repo/src/a/long/path/to/worker.ts";
    const firstLine = `    const workerName = "${"background worker ".repeat(6)}";`;
    const lines = [
      firstLine,
      "/* A multiline comment",
      ...Array.from({ length: 36 }, () => "    continue;"),
      "*/",
      "    continue;",
    ];
    const fields = {
      id: "read-source",
      runId: null,
      toolName: "read",
      input: { path },
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: [
        {
          type: "text",
          text: [
            `Read file ${path}, lines 2115-2154`,
            ...lines.map((text, index) => `${2115 + index}: ${text}`),
          ].join("\n"),
        },
      ],
    }) as { item: unknown };
    environmentQuery.error = null;
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo" },
    );
    screen.container.style.width = "390px";
    const toggle = screen.button(/^Read .*worker\.ts/);
    await click(toggle);
    const output = await vi.waitFor(() => {
      const region = screen.container.querySelector<HTMLElement>(
        '[aria-label="File contents"] [data-bottom-stick-viewport]',
      );
      expect(region).not.toBeNull();
      return region!;
    });
    const codeLines = Array.from(output.querySelectorAll("code"));
    const [first, second] = codeLines;
    const last = codeLines.at(-1)!;
    const hasSyntaxHighlight = (line: Element | undefined) =>
      Array.from(line?.querySelectorAll("span") ?? []).some((span) =>
        (span.getAttribute("style") ?? "").includes("--shiki-"),
      );
    expect(first?.textContent).toBe(firstLine);
    expect(first!.getBoundingClientRect().height).toBeGreaterThan(
      second!.getBoundingClientRect().height,
    );
    expect(output.scrollWidth).toBe(output.clientWidth);
    expect(output.scrollHeight).toBeGreaterThan(output.clientHeight);
    const lineNumbers = Array.from(
      output.querySelectorAll<HTMLElement>(".omp-code-gutter"),
      (gutter) => gutter.textContent,
    );
    expect(lineNumbers[0]).toBe("2115");
    expect(lineNumbers.at(-1)).toBe("2154");
    expect(screen.text()).not.toContain("Read file ");

    await userEvent.hover(page.getByText("worker.ts", { exact: true }));
    await vi.waitFor(() => {
      const viewport = document.querySelector('[data-slot="tooltip-viewport"]');
      expect(viewport?.textContent).toBe(path);
      expect(viewport?.querySelectorAll(":scope > span > span")).toHaveLength(
        path.split("/").length,
      );
    });

    await vi.waitFor(() => expect(hasSyntaxHighlight(first)).toBe(true));
    await vi.waitFor(() => expect(hasSyntaxHighlight(last)).toBe(true));
    await act(async () => {
      output.scrollTop = output.scrollHeight;
    });
    expect(hasSyntaxHighlight(last)).toBe(true);
    expect(hasSyntaxHighlight(codeLines[37])).toBe(true);
    expect(last.textContent).toBe(lines.at(-1));

    await click(output);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await click(toggle);
    await vi.waitFor(() => expect(screen.container.contains(output)).toBe(false));
  });

  const videoId =
    "native-omp-01a2a9db-a3fb-73cb-96b0-d9b8a0f7303b-1d0f693d-c481-4f22-bf7c-263743398934-mov";
  it.each([
    ["video_view", "/repo/clip.mov", "clip.mov"],
    ["read", "recording.mov", "recording.mov"],
    ["video_view", `/home/me/userdata/attachments/${videoId}.mov`, "recording.mov"],
  ])("plays a watched video on demand for %s %s", async (toolName, path, name) => {
    setup();
    const onImageExpand = vi.fn();
    using _threadAtom = vi.spyOn(environmentThreadDetails, "quietThreadAtom").mockReturnValue(
      Atom.make({
        projection: {
          subagents: [],
          visibleTurnItems: [],
          turnItems: [
            {
              type: "user_message",
              ordinal: 0,
              attachments: [
                { type: "file", id: videoId, name: "recording.mov", mimeType: "video/quicktime" },
              ],
            },
            {
              type: "user_message",
              ordinal: 2,
              attachments: [
                { type: "file", id: "later", name: "recording.mov", mimeType: "text/plain" },
              ],
            },
          ],
        },
      }) as never,
    );
    stubbedAsset.url = "/watched-source.mov";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("dynamic_tool", {
            toolName,
            ordinal: 1,
            runId: null,
            input: { path },
            output: [{ type: "text", text: "JPEG frame marker" }],
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
          }),
        ],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo", onImageExpand },
    );
    const play = await vi.waitFor(() => screen.button(`Play ${name}`));
    expect(screen.container.textContent).not.toContain("JPEG frame marker");
    expect(screen.container.querySelector("video[src], video[autoplay]")).toBeNull();
    await click(play);
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith({
      index: 0,
      images: [expect.objectContaining({ name, type: "video" })],
    });
  });

  it("keeps queued actions clickable beside a watched video after opening a long thought", async () => {
    setup();
    stubbedAsset.url = "/watched-source.mov";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const runId = RunId.make("run-1");
    const actions = vi.fn();
    const video = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        v2Item("dynamic_tool", {
          toolName: "video_view",
          input: { path: "/repo/recording.mov" },
          output: [{ type: "text", text: "Frame metadata" }],
          updatedAt: DateTime.makeUnsafe(CREATED_AT),
        }),
      ],
      optimisticMessages: [],
    });
    await using screen = await renderTimeline(
      [
        message("Inspect these frames", { runId }),
        work("reasoning", {
          runId,
          itemType: "reasoning",
          tone: "thinking",
          label: "Thought",
          detail: "Review this step in detail. ".repeat(120),
          toolLifecycleStatus: "completed",
        }),
        message("I’ll inspect the recording.", { role: "assistant", runId }, "reply"),
        ...video,
      ],
      {
        isWorking: true,
        runningRunId: runId,
        workspaceRoot: "/repo",
        transcriptStyle: "minimal",
        footer: (
          <ol className="relative">
            {["citation", "image", "follow-up"].map((id) => (
              <li key={id} data-queued-message-id={id}>
                <div data-queued-message-bubble>{id}</div>
                <button type="button" onClick={() => actions(id)}>
                  Edit {id}
                </button>
              </li>
            ))}
          </ol>
        ),
      },
    );
    // The live step swaps its summary for "Thought" while open.
    const disclosure = screen.getByRole("button", { name: /^(Thought$|Review this step)/ }).first();
    await expect.element(screen.getByRole("button", { name: "Play recording.mov" })).toBeVisible();
    await expect.element(disclosure).toBeVisible();
    if (disclosure.element().getAttribute("aria-expanded") === "true") await disclosure.click();
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "false");
    await disclosure.click();
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "true");
    await screen.getByRole("button", { name: "Edit citation" }).click();
    await disclosure.click();
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "false");
    await screen.getByRole("button", { name: "Edit follow-up" }).click();
    expect(actions.mock.calls).toEqual([["citation"], ["follow-up"]]);
  });

  it("keeps an unknown watched video attachment unavailable", async () => {
    setup();
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("dynamic_tool", {
            toolName: "video_view",
            runId: null,
            input: { path: `/home/me/userdata/attachments/${videoId}.mov` },
            outputOmitted: true,
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
          }),
        ],
        optimisticMessages: [],
      }),
    );
    await vi.waitFor(() => expect(screen.text()).toContain("Video unavailable"));
    expect(screen.container.querySelector("video")).toBeNull();
  });

  it("keeps the failure message for a watched video", async () => {
    setup();
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("dynamic_tool", {
            toolName: "video_view",
            status: "failed",
            runId: null,
            input: { path: "clip.mov" },
            output: [{ type: "text", text: "Unsupported codec" }],
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
          }),
        ],
        optimisticMessages: [],
      }),
    );
    await click(screen.button(/clip\.mov/));
    expect(screen.container.querySelector("pre[data-error]")?.textContent).toContain(
      "Unsupported codec",
    );
    expect(screen.container.querySelector("video")).toBeNull();
  });

  it("shows the absolute path once in an expanded missing-file error", async () => {
    setup();
    const relativePath = "opencode/missing.txt";
    const path = `/worktrees/feature/${relativePath}`;
    const fields = {
      id: "read-missing",
      runId: null,
      status: "failed",
      toolName: "read",
      input: { path: relativePath },
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: [{ type: "text", text: `File not found: ${relativePath}` }],
    }) as { item: unknown };
    environmentQuery.error = null;
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo", markdownCwd: "/worktrees/feature" },
    );
    const toggle = screen.button(/^Read .*missing\.txt/);
    await click(toggle);
    const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    await vi.waitFor(() => {
      expect(details?.querySelector("pre[data-error]")?.textContent).toBe(
        `File not found: ${path}`,
      );
    });
  });

  it.each([
    {
      provider: "Cursor SDK",
      path: "/repo/config.json",
      content: '{\n\n  "enabled": true\n}',
      output: { content: '{\n\n  "enabled": true\n}', totalLines: 4, fileSize: 22 },
    },
    {
      provider: "Grok ACP",
      path: "/repo/README.md",
      content: "# todo_list",
      // From the archived Grok 1.0.41 todo_list recording, with the workspace path resolved.
      output: {
        type: "ReadFile",
        FileContent: {
          content: "1→# todo_list\n",
          content_concise: "1→# todo_list\n",
          absolute_path: "/repo/README.md",
          offset: null,
          raw_output: "# todo_list\n",
          total_lines: 2,
        },
      },
    },
  ])(
    "opens a whole-file $provider read without a gutter or range",
    async ({ path, content, output }) => {
      setup();
      await using screen = await renderTimeline(
        deriveTimelineEntriesFromVisibleTurnItems({
          visibleTurnItems: [
            v2Item("dynamic_tool", {
              id: "read-config",
              runId: null,
              toolName: "Read",
              input: { path },
              output,
              updatedAt: DateTime.makeUnsafe(CREATED_AT),
            }),
          ],
          optimisticMessages: [],
        }),
        { workspaceRoot: "/repo" },
      );
      const toggle = screen.button(/^Read /);
      await click(toggle);
      const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
      const region = details?.querySelector('[aria-label="File contents"]');
      const lines = Array.from(region?.querySelectorAll("code") ?? []);
      expect(lines.map((line) => line.textContent)).toEqual(content.split("\n"));
      for (const line of lines) {
        expect(line.getBoundingClientRect().height).toBeGreaterThan(0);
      }
      expect(region?.querySelector(".omp-code-gutter")).toBeNull();
      expect(details?.textContent).not.toMatch(/L\d+-\d+/);
    },
  );

  it("toggles an answered feedback report from the keyboard", async () => {
    setup();
    using consoleError = vi.spyOn(console, "error");
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("feedback_request", {
            feedbackStatus: "sent",
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
            preview: {
              kind: "bug",
              subject: "Sample subject",
              expected: "",
              actual: "",
              workaround: "",
              trace: null,
            },
          }),
        ],
        optimisticMessages: [],
      }),
    );
    const toggle = screen.getByRole("button", { name: /Feedback for the T3 team/ });
    toggle.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard(" ");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("shows empty answers to a question in the row and its details", async () => {
    setup();
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [
          v2Item("user_input_request", {
            updatedAt: DateTime.makeUnsafe(CREATED_AT),
            requestId: "question",
            questions: [
              {
                id: "target",
                header: "Target",
                question: "Which target?",
                options: [{ label: "Submit empty value", description: "", value: "" }],
              },
              {
                id: "extras",
                header: "Extras",
                question: "Which extras?",
                options: [],
                multiSelect: true,
              },
            ],
            questionAnswer: {
              requestId: "question",
              answers: { target: "", extras: [] },
              attachmentsByQuestionId: {},
              questionTextById: { target: "Which target?", extras: "Which extras?" },
            },
          }),
        ],
        optimisticMessages: [],
      }),
    );
    const row = screen.button(/Which target\?/);
    expect(row.textContent).toContain("Submit empty value · None selected");
    await click(row);
    await vi.waitFor(() => expect(screen.text()).toContain("Which extras?None selected"));
  });
});

describe("MessagesTimeline messages", () => {
  it("settles when equally long messages have very different rendered heights", async () => {
    const props = baseProps();
    const tall = message("a\n\n".repeat(6000), { role: "assistant" }, "tall");
    const earlier = Array.from({ length: 80 }, (_, index) =>
      message(
        `<details><summary>Reply ${index}</summary>${"compact ".repeat(2250)}</details>`,
        { role: "assistant" },
        `earlier-${index}`,
      ),
    );
    let nestedCommits = 0;
    let maxNestedCommits = 0;
    const onRender = (_id: string, phase: string) => {
      nestedCommits = phase === "nested-update" ? nestedCommits + 1 : 0;
      maxNestedCommits = Math.max(maxNestedCommits, nestedCommits);
    };
    const timeline = (entries: Entry[]) => (
      <Profiler id="timeline" onRender={onRender}>
        <MessagesTimeline {...props} timelineEntries={entries} />
      </Profiler>
    );
    await using screen = await renderElement(timeline([tall]));
    await vi.waitFor(() =>
      expect(props.listRef.current?.getState().sizeAtIndex(0)).toBeGreaterThan(100_000),
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await act(() => {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await screen.rerender(timeline([...earlier, tall]));
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 0, animated: false });
    });
    await vi.waitFor(async () => {
      await act(() => {
        viewport.scrollTop = 0;
        viewport.dispatchEvent(new Event("scroll"));
      });
      expect(screen.text().includes("Reply 0")).toBe(true);
      expect(props.listRef.current!.getState().sizeAtIndex(0)).toBeGreaterThan(0);
    });
    expect(maxNestedCommits).toBeLessThan(20);
  });

  it("keeps rows in item order after a reload or thread switch, before any timer runs", async () => {
    setup();
    // NVDA's browse mode keeps the first DOM order it reads, so a timer that sorts rows later is too late.
    using _timers = fakeTimers();
    const thread = (name: string) =>
      Array.from({ length: 120 }, (_, index) =>
        message(
          `${name} turn ${index}:\n\n${"x ".repeat(200)}`,
          { role: index % 2 === 0 ? "user" : "assistant" },
          `${name}-${index}`,
        ),
      );
    const props = baseProps();
    await using screen = await renderElement(
      <MessagesTimeline {...props} timelineEntries={thread("A")} />,
    );
    const turnsInDomOrder = () =>
      [...screen.container.querySelectorAll("h3")].map((heading) =>
        Number(/turn (\d+):/.exec(heading.parentElement?.textContent ?? "")?.[1]),
      );
    const expectItemOrder = () => {
      const turns = turnsInDomOrder();
      expect(turns).toEqual(turns.toSorted((a, b) => a - b));
    };

    expect(screen.text()).toContain("A turn 118:");
    expect(turnsInDomOrder()).toContain(0);
    expectItemOrder();

    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-other`}
        timelineEntries={thread("B")}
      />,
    );
    expect(screen.text()).toContain("B turn 118:");
    expect(screen.text()).not.toContain("A turn");
    expectItemOrder();
  });

  it("opens a working parent thread at its end without landing short", async () => {
    setup();
    const props = baseProps();
    const parent = Array.from({ length: 30 }, (_, index) =>
      message(
        `Parent turn ${index}:\n\n${"x ".repeat(200)}`,
        { role: index % 2 === 0 ? "user" : "assistant" },
        `parent-${index}`,
      ),
    );
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        parentThreadLink={{ title: "Parent thread", open: () => {} }}
        timelineEntries={[message("Short child reply.", { role: "assistant" }, "child-0")]}
      />,
    );
    expect(screen.text()).toContain("Subagent of");
    const viewport = props.listRef.current!.getScrollableNode()!;
    const end = () => viewport.scrollHeight - viewport.clientHeight;
    // Distance from the end as each scroll lands, against the content height at that moment.
    const shortfalls: number[] = [];
    viewport.addEventListener("scroll", () =>
      shortfalls.push(Math.round(end() - viewport.scrollTop)),
    );

    // A working parent's footer (queued turns, its subagents) is taller than the child's.
    await screen.rerender(
      <MessagesTimeline
        {...props}
        routeThreadKey={`${props.routeThreadKey}-parent`}
        timelineEntries={parent}
        footer={<div style={{ height: 300 }}>Waiting on 4 subagents</div>}
        isWorking
      />,
    );
    await vi.waitFor(() => {
      expect(screen.text()).toContain("Parent turn 29:");
      expect(end() - viewport.scrollTop).toBeLessThanOrEqual(1);
      expect(shortfalls.length).toBeGreaterThan(0);
    });

    expect(shortfalls).toEqual(shortfalls.map(() => 0));
  });

  it("opens at the last user message and lets go of the end when the reply overflows", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    const onIsAtEndChange = vi.fn();
    await using screen = await renderElement(
      <MessagesTimeline
        {...props}
        onIsAtEndChange={onIsAtEndChange}
        timelineEntries={[
          message("Earlier question.", {}, "question-0"),
          message("Earlier answer.\n\n".repeat(40), { role: "assistant" }, "answer-0"),
          message("Latest question.", {}, "question-1"),
          message("Latest answer.\n\n".repeat(80), { role: "assistant" }, "answer-1"),
        ]}
      />,
    );
    const viewport = props.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const question = page.getByText("Latest question.").element();
      const offset = question.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(80);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeGreaterThan(1);
      expect(onIsAtEndChange).toHaveBeenLastCalledWith(false);
    });
    expect(screen.text()).toContain("Latest answer.");
  });

  it("renders unsafe user HTML as inert source text", async () => {
    const source =
      '<script>globalThis.__t3Xss = 1</script><img src="x" onerror="globalThis.__t3Xss = 2">';
    await using screen = await renderTimeline([message(source)]);
    expect(screen.text()).toContain(source);
    expect(screen.container.querySelector("script, img")).toBeNull();
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  it("renders sanitized raw HTML in assistant messages", async () => {
    await using screen = await renderTimeline([
      message(
        [
          '<details onclick="globalThis.__t3Xss = 1">',
          "<summary>Safe details</summary>",
          "<script>globalThis.__t3Xss = 2</script>",
          '<img src="x" onerror="globalThis.__t3Xss = 3">',
          '<a href="javascript:globalThis.__t3Xss = 4">Unsafe link</a>',
          "</details>",
        ].join(""),
        { role: "assistant" },
      ),
    ]);
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-markdown-details]")).not.toBeNull(),
    );
    expect(screen.container.querySelector("[data-markdown-details]")?.textContent).toContain(
      "Safe details",
    );
    expect(screen.text()).not.toContain("<details");
    expect(screen.container.querySelector("script, [onclick], [onerror]")).toBeNull();
    expect(screen.container.innerHTML).not.toContain("javascript:");
    await click(screen.button("Safe details"));
    expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
  });

  const disclosureModes = ["inline", "delayed"];
  it.each(disclosureModes)(
    "shows what the entry opened and never pushes it away when toggling %s output",
    async (mode) => {
      const inline = mode === "inline" || mode === "at-end";
      setup();
      environmentQuery.data =
        mode === "grouped-end"
          ? {
              output: { text: `${"output line\n".repeat(10)}TOOL_INPUT_END`, truncated: false },
              running: false,
            }
          : null;
      environmentQuery.error = null;
      const props = baseProps();
      const composerOverlayHeight = mode === "grouped-end" ? 140 : 200;
      const tallEntries = Array.from({ length: 12 }, (_, index) =>
        message(
          `Message ${index}\n\n${"Long paragraph. ".repeat(80)}`,
          { role: "assistant" },
          `tall-${index}`,
        ),
      );
      const projectedItem = makeStreamingTimelineFixture().visibleTurnItems[1]!;
      const source = {
        detail: () => Atom.make(AsyncResult.initial()),
        commandOutput: () => Atom.make(AsyncResult.initial()),
      };
      let routeThreadKey = props.routeThreadKey;
      const timeline = () => (
        <MessagesTimeline
          {...props}
          routeThreadKey={routeThreadKey}
          liveFollowEnabled={mode === "at-end"}
          isWorking={mode === "at-end"}
          {...(inline
            ? {}
            : {
                turnItemSource: {
                  detail: () => source.detail(),
                  commandOutput: () => source.commandOutput(),
                },
              })}
          contentInsetEndAdjustment={composerOverlayHeight}
          timelineEntries={[
            ...tallEntries.slice(0, 6),
            {
              id: "tool-near-composer",
              kind: "work",
              createdAt: CREATED_AT,
              entry: {
                id: "tool-near-composer",
                createdAt: CREATED_AT,
                label: "Example tool",
                toolTitle: "Example tool",
                tone: "tool",
                itemType: "dynamic_tool",
                toolLifecycleStatus: "completed",
                toolData: { input: { query: `${"x".repeat(1200)} TOOL_INPUT_END` } },
                ...(inline
                  ? {}
                  : {
                      itemType: "command_execution",
                      projectedItem,
                      structuredPayload: projectedItem.item,
                    }),
              },
            },
            ...(mode.startsWith("grouped-")
              ? [
                  {
                    id: "another-tool",
                    kind: "work" as const,
                    createdAt: CREATED_AT,
                    entry: {
                      id: "another-tool",
                      createdAt: CREATED_AT,
                      label: "Other tool",
                      tone: "tool" as const,
                      itemType: "dynamic_tool" as const,
                      toolLifecycleStatus: "completed" as const,
                      toolData: { input: { query: "other" } },
                    },
                  },
                ]
              : []),
            ...(mode === "grouped-end"
              ? [message("Completed.", { role: "assistant" }, "final-message")]
              : mode === "at-end"
                ? [message("Done.", { role: "assistant" }, "final-message")]
                : tallEntries.slice(6)),
          ]}
        />
      );
      await using screen = await renderElement(
        mode === "grouped-delayed" ? (
          <MessagesTimeline {...props} timelineEntries={[message("Previous thread")]} />
        ) : (
          timeline()
        ),
      );
      if (mode === "grouped-end") screen.container.style.height = "648px";
      await vi.waitFor(() => expect(props.listRef.current?.getScrollableNode()).toBeTruthy());
      const viewport = props.listRef.current!.getScrollableNode()!;
      if (mode === "grouped-delayed") {
        routeThreadKey = `${routeThreadKey}-switched`;
        await screen.rerender(timeline());
        await vi.waitFor(() => expect(viewport.scrollHeight).toBeGreaterThan(3000));
        await act(() => viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 })));
      }
      if (mode.startsWith("grouped-")) {
        const group = () =>
          screen.container.querySelector<HTMLElement>(
            '[data-timeline-row-kind="work-toggle"] button',
          );
        // Rows above the group are measured after the first scroll lands, so the
        // group can settle off screen, where its expanded rows never mount.
        await vi.waitFor(async () => {
          await act(() => {
            void props.listRef.current!.scrollToIndex({ index: 6, animated: false });
          });
          const viewportRect = viewport.getBoundingClientRect();
          const groupRect = group()?.getBoundingClientRect();
          expect(groupRect?.top).toBeGreaterThanOrEqual(viewportRect.top);
          expect(groupRect?.bottom).toBeLessThanOrEqual(
            viewportRect.bottom - composerOverlayHeight,
          );
        });
        await click(group()!);
        await vi.waitFor(() =>
          expect(
            screen.container.querySelector('[data-work-entry-id="tool-near-composer"]'),
          ).not.toBeNull(),
        );
        if (mode === "grouped-delayed") {
          await click(
            screen.container.querySelector<HTMLElement>(
              '[data-work-entry-id="tool-near-composer"]',
            )!,
          );
          await vi.waitFor(() => expect(screen.text()).toContain("Loading output"));
          await click(group()!);
        }
      }
      const header = () => {
        if (mode === "grouped-end")
          return screen.container.querySelector<HTMLElement>(
            '[data-work-entry-id="tool-near-composer"]',
          )!;
        if (mode === "grouped-delayed")
          return screen.container.querySelector<HTMLElement>(
            '[data-timeline-row-kind="work-toggle"] button',
          )!;
        const rows = screen.container.querySelectorAll<HTMLElement>(
          '[data-timeline-row-kind="work"] button.tool-header-disclosure',
        );
        if (!rows[0]) throw new Error(screen.text());
        return rows[0];
      };
      const visibleBottom = () => viewport.getBoundingClientRect().bottom - composerOverlayHeight;
      await act(() => {
        void props.listRef.current!.scrollToIndex({ index: 6, animated: false });
      });
      if (mode === "at-end") {
        await act(() => {
          void props.listRef.current!.scrollToEnd({ animated: false });
        });
        await vi.waitFor(() => expect(props.listRef.current!.getState().isFollowingEnd).toBe(true));
      } else {
        await vi.waitFor(async () => {
          await act(() => {
            viewport.scrollTop += header().getBoundingClientRect().bottom - (visibleBottom() - 8);
            viewport.dispatchEvent(new Event("scroll"));
          });
          expect(resolveTimelineIsAtEnd(props.listRef.current!.getState())).toBe(false);
          expect(header().getBoundingClientRect().bottom).toBeLessThanOrEqual(visibleBottom());
          expect(header().getBoundingClientRect().top).toBeGreaterThan(
            viewport.getBoundingClientRect().top,
          );
        });
      }

      const disclosureHeight = () => {
        const content =
          mode === "grouped-delayed"
            ? viewport.querySelector("[data-tool-group-scroll]")
            : header().closest("[data-timeline-row-id]");
        const rowId =
          content?.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
        const state = props.listRef.current!.getState();
        const index = rowId === undefined ? undefined : state.indexByKey(rowId);
        return index === undefined ? 0 : state.sizeAtIndex(index);
      };
      const collapsedHeight = disclosureHeight();
      const headerTop = header().getBoundingClientRect().top;
      await click(header());
      if (!inline && mode !== "grouped-end") {
        await vi.waitFor(() => expect(screen.text()).toContain("Loading output"));
        environmentQuery.data = {
          output: { text: `${"output line\n".repeat(20)}TOOL_INPUT_END`, truncated: false },
          running: false,
        };
        await screen.rerender(timeline());
      }
      await vi.waitFor(() => {
        expect(screen.text()).toContain("TOOL_INPUT_END");
        expect(disclosureHeight()).toBeGreaterThan(collapsedHeight);
      });

      if (!inline) {
        expect(screen.container.querySelector('[data-t3-part="tool-output"]')).not.toBeNull();
      }
      // The page moves only as far as it takes to show the output, or until the entry is at the top.
      const settled = () =>
        vi.waitFor(() => expect(viewport.dataset.foldAnchored).toBeUndefined(), { timeout: 3000 });
      await settled();
      const openedTop = header().getBoundingClientRect().top;
      expect(openedTop).toBeLessThanOrEqual(headerTop + 1);
      expect(openedTop).toBeGreaterThanOrEqual(viewport.getBoundingClientRect().top);

      await click(header());
      await vi.waitFor(() => {
        expect(screen.text()).not.toContain("TOOL_INPUT_END");
        expect(disclosureHeight()).toBeLessThanOrEqual(collapsedHeight + 1);
      });
      await settled();
      expect(Math.abs(header().getBoundingClientRect().top - openedTop)).toBeLessThanOrEqual(1);
    },
  );
});

const CITATION_REQUEST = {
  key: "activation-1",
  citation: {
    version: 1,
    environmentId: ENVIRONMENT_ID,
    threadId: ThreadId.make("thread-cited"),
    messageId: MessageId.make("cited"),
    text: "the cited answer",
    start: 0,
    end: 16,
    prefix: "",
    suffix: "",
  },
} satisfies NonNullable<TimelineProps["citationRequest"]>;

describe("MessagesTimeline citations", () => {
  it("moves focus to the cited response so screen readers follow it", async () => {
    await using _screen = await renderTimeline(
      [
        message("A question", {}, "question"),
        message("the cited answer", { role: "assistant" }, "cited"),
      ],
      { citationRequest: CITATION_REQUEST, citationHistory: { _tag: "found" } },
    );
    await vi.waitFor(() => {
      const cited = document.querySelector("[data-citation-highlighted]");
      expect(cited?.textContent).toContain("the cited answer");
      expect(cited?.contains(document.activeElement)).toBe(true);
    });
  });

  function CitationFollowTimeline({
    entries,
    routeThreadKey,
    citationRequest,
  }: {
    entries: Entry[];
    routeThreadKey: string;
    citationRequest: NonNullable<TimelineProps["citationRequest"]> | null;
  }) {
    const [staticProps] = useState(baseProps);
    const listRef = useRef<LegendListRef | null>(null);
    const [, setTimelineAnchor] = useState<{
      readonly threadKey: string | null;
      readonly messageId: MessageId | null;
    }>({ threadKey: routeThreadKey, messageId: null });
    const follow = useTimelineFollow({
      legendListRef: listRef,
      composerTimelineInset: 0,
      routeThreadKey,
      activeThreadKey: routeThreadKey,
      isServerThread: false,
      serverProjection: null,
      threadStatus: "live",
      activeActivityRun: null,
      activeRunningTurnId: null,
      timelineEntries: entries,
      timelineAnchorMessageId: null,
      setTimelineAnchor,
    });
    return (
      <div className="relative flex h-80 w-[640px] flex-col">
        <MessagesTimeline
          {...staticProps}
          listRef={listRef}
          routeThreadKey={routeThreadKey}
          displayThreadKey={routeThreadKey}
          timelineEntries={entries}
          citationRequest={citationRequest}
          citationHistory={{ _tag: "found" }}
          liveFollowEnabled={follow.timelineLiveFollowEnabled}
          onIsAtEndChange={follow.onIsAtEndChangeStable}
          onViewportAttach={follow.attachTimelineViewport}
        />
        <ScrollToEndButton
          shown={follow.showScrollToBottom}
          summary={null}
          bottom={4}
          onScrollToEnd={() => follow.scrollToBoundary("End")}
        />
      </div>
    );
  }

  it("shows Scroll to end when opening a remembered scrolled-up thread", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-remount-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `remount-user-${index}`),
      message(`Answer ${index}`, { role: "assistant" }, `remount-assistant-${index}`),
    ]).flat();
    rememberTimelinePosition(
      routeThreadKey,
      { rowId: "entry-remount-user-4", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-remount-user-4"]');
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - viewport.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.button("Next turn")).not.toBeDisabled();
    });
    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();

    viewport.scrollTop = viewport.scrollHeight;
    await expect
      .element(screen.getByRole("button", { name: "Scroll to end" }))
      .not.toBeInTheDocument();
  });

  it("shows Scroll to end after a text selection drag scrolls the timeline up", async () => {
    setup();
    const routeThreadKey = `environment-local:thread-select-${Math.random().toString(36).slice(2)}`;
    const entries = Array.from({ length: 16 }, (_, index) => [
      message(`Question ${index}`, {}, `select-user-${index}`),
      message(`Answer ${index} `.repeat(40), { role: "assistant" }, `select-assistant-${index}`),
    ]).flat();
    await using screen = await renderElement(
      <CitationFollowTimeline
        entries={entries}
        routeThreadKey={routeThreadKey}
        citationRequest={null}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    const distanceFromEnd = () =>
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    await vi.waitFor(() => {
      expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight * 3);
      expect(distanceFromEnd()).toBeLessThanOrEqual(2);
    });
    const lastAnswer = screen.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="entry-select-assistant-15"]',
    )!;
    // KM assistant rows end with metadata, so start selection in rendered answer text.
    const answerTextPoint = () => {
      if (viewport.querySelector("[data-markdown-pending], [data-markdown-error]")) return null;
      const answerText = lastAnswer.querySelector<HTMLElement>('[data-thread-find-text="true"]');
      if (!answerText) return null;
      const walker = viewport.ownerDocument.createTreeWalker(answerText, NodeFilter.SHOW_TEXT);
      let lastText: Node | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.trim()) lastText = node;
      }
      if (!lastText) return null;
      const range = viewport.ownerDocument.createRange();
      range.selectNodeContents(lastText);
      const viewportBox = viewport.getBoundingClientRect();
      const textRects = range.getClientRects();
      for (let index = textRects.length - 1; index >= 0; index -= 1) {
        const rect = textRects.item(index);
        if (!rect) continue;
        const left = Math.max(rect.left, viewportBox.left);
        const right = Math.min(rect.right, viewportBox.right);
        const top = Math.max(rect.top, viewportBox.top);
        const bottom = Math.min(rect.bottom, viewportBox.bottom);
        if (right <= left || bottom <= top) continue;
        return {
          x: Math.round(left + Math.min(2, (right - left) / 2)),
          y: Math.round(top + (bottom - top) / 2),
        };
      }
      return null;
    };
    await vi.waitFor(() => {
      expect(answerTextPoint()).not.toBeNull();
    });
    const start = answerTextPoint();
    if (!start) throw new Error("Expected a rendered answer text rect inside the timeline");
    const { x, y: startY } = start;
    const box = viewport.getBoundingClientRect();
    const mouse = (
      type: "mousePressed" | "mouseMoved" | "mouseReleased",
      y: number,
      buttons: number,
    ) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons,
        clickCount: 1,
      });
    await mouse("mousePressed", startY, 1);
    await mouse("mouseMoved", startY - 20, 1);
    // Holding the drag above the viewport makes the browser scroll the selection into history.
    let step = 0;
    await vi.waitFor(
      async () => {
        step += 1;
        await mouse("mouseMoved", Math.max(1, Math.round(box.top) - 30 - (step % 2)), 1);
        expect(distanceFromEnd()).toBeGreaterThan(viewport.clientHeight * 2);
      },
      { timeout: 5_000, interval: 50 },
    );
    await mouse("mouseReleased", Math.max(1, Math.round(box.top) - 30), 0);
    expect(distanceFromEnd()).toBeGreaterThan(viewport.clientHeight);
    expect(String(getSelection()).length).toBeGreaterThan(0);

    await expect.element(screen.getByRole("button", { name: "Scroll to end" })).toBeVisible();
  });
});

describe("MessagesTimeline automation prompts", () => {
  it("folds an automation prompt into a bubble titled by its task", async () => {
    setup({ scheduledTasks: [{ id: TASK_ID, title: "Nightly triage" }] });
    await using screen = await renderTimeline([
      message(AUTOMATION_PROMPT, { scheduledTaskId: TASK_ID }),
    ]);
    const row = screen.button(/^Automation/);
    expect(row.textContent).toContain("Nightly triage");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("close duplicates");

    await click(row);
    expect(screen.text()).toContain("Label every new issue and close duplicates.");
    const link = [...screen.container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Open automation",
    );
    expect(link?.getAttribute("href")).toContain(`taskId=${TASK_ID}`);
    expect(screen.buttons(/copy/i)).not.toHaveLength(0);
  });
});

const SENDER_THREAD_ID = ThreadId.make("thread-sender");
const AGENT_MESSAGE = "Review finished\n\nThe migration drops the index before backfilling it.";

describe("MessagesTimeline agent messages", () => {
  it("folds the older exchanges into one line without hiding the latest response", async () => {
    setup();
    const entries = ["first", "second", "last"].flatMap((key) => {
      const runId = RunId.make(key);
      return [
        message(
          `Question ${key}`,
          { runId, createdBy: "agent", senderThreadId: SENDER_THREAD_ID },
          `ask-${key}`,
        ),
        message(`Answer ${key}`, { runId, role: "assistant" }, `answer-${key}`),
      ];
    });
    await using screen = await renderTimeline(entries);
    const fold = () => screen.button("2 earlier updates");
    await vi.waitFor(() => expect(fold()).toHaveAttribute("aria-expanded", "false"));
    expect(fold().textContent).toContain("Answer second");
    expect(screen.text()).not.toContain("Answer first");
    expect(screen.text()).toContain("Answer last");
    await click(fold());
    await vi.waitFor(() => expect(screen.text()).toContain("Answer first"));
    await click(fold());
    await vi.waitFor(() => expect(screen.text()).not.toContain("Answer first"));
    expect(screen.text()).toContain("Answer last");
  });

  it.each(["shell", "broadcast"])(
    "shows the %s recipient and opens the message, not the transport",
    async (kind) => {
      setup();
      const primary = ThreadId.make("cleanup");
      const other = ThreadId.make("build");
      const titles: Record<ThreadId, string> = {
        [primary]: "Storage Cleanup Manager",
        [other]: "Build monitor",
      };
      environmentQuery.titles = Atom.make<AsyncResult.AsyncResult<Record<ThreadId, string>, never>>(
        AsyncResult.success(titles),
      );
      onTestFinished(() => {
        environmentQuery.titles = null;
      });
      const body = "Keep the Android intermediates.\nNo files were deleted.";
      const common = { runId: null, updatedAt: DateTime.makeUnsafe(CREATED_AT) };
      const item =
        kind === "shell"
          ? v2Item("command_execution", {
              ...common,
              input: `mcp__t3-code__t3_thread_send -j '${JSON.stringify({ threadId: primary, message: body })}' |jq '{delivery}'`,
              output: '{"delivery":"steered"}',
            })
          : v2Item("dynamic_tool", {
              ...common,
              toolName: "mcp__t3-code__t3_thread_broadcast",
              input: { threadIds: [primary, other], message: body },
              output: {
                results: [
                  { threadId: primary, delivery: "steered" },
                  { threadId: other, error: { code: "busy", message: "Unavailable" } },
                ],
              },
            });
      const entries = deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [item],
        optimisticMessages: [],
      });
      await using screen = await renderTimeline(entries);
      const button = () => screen.button(/Storage Cleanup Manager/);
      await vi.waitFor(() => expect(button()).toHaveAttribute("aria-expanded", "false"));
      if (kind === "broadcast") expect(button().textContent).toContain("Build monitor");
      await click(button());
      await vi.waitFor(() => expect(button()).toHaveAttribute("aria-expanded", "true"));
      expect(screen.text()).toContain(body);
      expect(screen.text()).not.toContain("mcp__t3-code__");
      expect(screen.text()).not.toContain("steered");
      if (kind === "broadcast") expect(screen.text()).toContain("Build monitorFailed");
      await click(button());
      await vi.waitFor(() => expect(button()).toHaveAttribute("aria-expanded", "false"));
    },
  );

  it("folds a message from another agent into a one-line preview", async () => {
    setup();
    const onOpenThread = vi.fn();
    await using screen = await renderTimeline(
      [
        message(AGENT_MESSAGE, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID }),
        // Sent from a linked environment this client does not reach.
        message(
          "Linked review finished",
          {
            createdBy: "agent",
            linkedSender: {
              environmentId: EnvironmentId.make("environment-linked"),
              threadId: SENDER_THREAD_ID,
              title: "Release lead",
            },
          },
          "message-linked",
        ),
      ],
      { onOpenThread },
    );
    const row = screen.button(/^Agent/);
    expect(row.textContent).toContain("Review finished");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.text()).not.toContain("drops the index");
    expect(screen.buttons("Open thread")).toHaveLength(0);

    await click(row);
    expect(screen.text()).toContain("The migration drops the index before backfilling it.");
    await click(screen.button("Open thread"));
    expect(onOpenThread).toHaveBeenCalledWith(SENDER_THREAD_ID, ENVIRONMENT_ID);

    await click(screen.button(/^Agent/));
    await vi.waitFor(() => expect(screen.text()).not.toContain("drops the index"));

    // The linked sender shows the title it sent, and its thread cannot be opened from here.
    await click(screen.button(/^Release lead/));
    expect(screen.buttons("Open thread")).toHaveLength(0);
  });

  it("reveals a find match inside a folded agent message", async () => {
    setup();
    const text = `${"Checked the next file.\n\n".repeat(16)}The migration drops the index.`;
    await using screen = await renderTimeline(
      [message(text, { createdBy: "agent", senderThreadId: SENDER_THREAD_ID })],
      {
        findExpanded: true,
        findQuery: "drops the index",
        activeFindMatch: { entryId: "entry-message-1", runId: null, occurrence: 0 },
      },
    );
    await vi.waitFor(() =>
      expect(screen.button(/^Agent/).getAttribute("aria-expanded")).toBe("true"),
    );
    const { range } = collectThreadFindRanges(screen.container, "drops the index")[0]!;
    const body = screen.container.querySelector("[data-user-message-body]")!;
    expect(range.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(range.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      body.getBoundingClientRect().bottom,
    );
    // The find ::highlight rules match only under this marker.
    expect(
      range.startContainer.parentElement?.closest("[data-thread-find-highlights]"),
    ).not.toBeNull();
  });
});

it.each(["minimal", "minimal-plus", "km"] as const)(
  "keeps the %s to-do panel under the prompt's edge when toggled",
  async (transcriptStyle) => {
    const runId = RunId.make("prompt-with-todos");
    const entries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        v2Item("todo_list", {
          runId,
          planId: "review",
          updatedAt: DateTime.makeUnsafe(CREATED_AT),
          steps: [
            { id: "read", text: "Review the previous session", status: "completed" },
            { id: "plan", text: "Plan the next steps", status: "completed" },
            { id: "write", text: "Write the first draft", status: "completed" },
            {
              id: "verify",
              text: "Run post-SFT RLVR unlock assay and train q_phi if earned",
              status: "running",
            },
          ],
        }),
      ],
      optimisticMessages: [],
    });
    await using screen = await renderTimeline(
      [
        message(
          "Continue the work from the previous session. Review the plan, write the first draft and verify the result.",
          { runId },
        ),
        ...entries,
      ],
      { transcriptStyle },
    );
    screen.container.style.width = "min(100%, 700px)";
    const header = await vi.waitFor(() => screen.button(/3 of 4 to-dos/));
    const prompt = screen.container.querySelector("[data-user-message-bubble]")!;
    const panel = screen.container.querySelector("[data-turn-todos]")!;
    const { width } = panel.getBoundingClientRect();
    const checkDock = async () => {
      const bubble = prompt.getBoundingClientRect();
      const todos = panel.getBoundingClientRect();
      expect(todos.top).toBeGreaterThan(bubble.bottom);
      expect(todos.right).toBeCloseTo(bubble.right, 0);
      expect(todos.width).toBe(width);
      if (import.meta.env.VITE_CAPTURE_COMPOSER_BUMPS === "1" && transcriptStyle === "minimal") {
        const state = header.getAttribute("aria-expanded") === "true" ? "open" : "closed";
        await page.elementLocator(prompt.parentElement!).screenshot({
          animations: "disabled",
          path: `../../../../../.parity-shots/prompt-todos-${state}.png`,
        });
      }
    };
    expect(header.getAttribute("aria-expanded")).toBe("false");
    await checkDock();
    const collapsedHeight = panel.getBoundingClientRect().height;
    await click(header);
    await vi.waitFor(() =>
      expect(panel.getBoundingClientRect().height).toBeGreaterThan(collapsedHeight),
    );
    const formula = panel.querySelector('[data-markdown-copy="q_phi"]');
    expect(formula?.querySelector("msub mi:last-child")?.textContent).toBe("ϕ");
    const output = formula?.querySelector(".chat-markdown-katex-output");
    expect(output?.clientWidth).toBeGreaterThan(0);
    expect(output?.scrollWidth).toBe(output?.clientWidth);
    await checkDock();
    await click(header);
    await vi.waitFor(() => expect(panel.getBoundingClientRect().height).toBe(collapsedHeight));
  },
);

describe("MessagesTimeline attachments", () => {
  const annotation = {
    version: 1 as const,
    kind: "preview-annotation" as const,
    contextId: ComposerContextId.make("preview-annotation_sidebar"),
    label: "Sidebar feedback",
    annotationId: "sidebar",
    pageUrl: "https://example.com/",
    pageTitle: "Example",
    comment: "Leave more space by the sidebar",
    targetSummary: "1 marked region",
    styleChanges: [],
    regionCount: 1,
  };

  const legacyAnnotationText = [
    "Review this sidebar",
    "",
    "<preview_annotation>",
    "Preview annotation:",
    "Id: sidebar",
    "Page: Example",
    "Comment: Leave more space by the sidebar",
    "Targets: 1 marked region",
    "The attached screenshot is the annotated preview crop.",
    "</preview_annotation>",
  ].join("\n");
  it.each([
    {
      label: "shows the screenshot its record names inside the annotation",
      screenshotContextId: "image_shot",
      name: "shot.png",
      legacy: false,
      inAnnotation: true,
    },
  ])("$label", async ({ screenshotContextId, name, legacy, inAnnotation }) => {
    const image = {
      version: 1 as const,
      kind: "image" as const,
      contextId: ComposerContextId.make("image_shot"),
      label: name,
      attachmentId: "shot",
      name,
      mimeType: "image/png",
      sizeBytes: 70,
    };
    const record = screenshotContextId
      ? { ...annotation, screenshotContextId: ComposerContextId.make(screenshotContextId) }
      : annotation;
    await using screen = await renderTimeline([
      message(
        legacy
          ? legacyAnnotationText
          : `Review this sidebar\n\n${formatComposerContextReference(annotation)}`,
        {
          attachments: [
            {
              type: "image",
              id: "shot",
              name,
              mimeType: "image/png",
              sizeBytes: 70,
              previewUrl:
                "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
            },
          ],
          ...(legacy ? {} : { context: { version: 1, records: [record, image] } }),
        },
      ),
    ]);
    await vi.waitFor(() => expect(screen.buttons(/^Preview annotation,/)).toHaveLength(1));
    await click(screen.button(/^Preview annotation,/));
    if (inAnnotation) {
      await expect.element(page.getByRole("dialog").getByRole("img")).toBeVisible();
      expect(screen.buttons(`Preview ${name}`)).toHaveLength(0);
    } else {
      await expect.element(page.getByText("Screenshot unavailable")).toBeVisible();
      expect(screen.buttons(`Preview ${name}`)).toHaveLength(1);
    }
  });

  it("plays audio with unknown duration and enables seeking once the total is known", async () => {
    const onOpen = vi.fn();
    await using screen = await renderElement(
      <div dir="rtl">
        <AudioPreview compact src="/recording.webm" name="recording.webm" onOpen={onOpen} />
      </div>,
    );
    const audio = screen.container.querySelector("audio")!;
    const rail = screen.container.querySelector('input[type="range"]')!;
    using duration = vi.spyOn(audio, "duration", "get").mockReturnValue(Infinity);
    using play = vi.spyOn(audio, "play").mockResolvedValue();
    expect(audio.hasAttribute("src")).toBe(false);
    expect(rail).toHaveProperty("disabled", true);
    await click(screen.button("Play recording.webm"));
    expect(play).toHaveBeenCalledOnce();
    await act(() => {
      vi.spyOn(audio, "currentTime", "get").mockReturnValue(3);
      audio.dispatchEvent(new Event("play"));
      audio.dispatchEvent(new Event("timeupdate"));
    });
    expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
    expect(screen.text()).toContain("0:03");
    await act(() => {
      duration.mockReturnValue(10);
      audio.dispatchEvent(new Event("durationchange"));
    });
    expect(screen.text()).toContain("−0:07");
    expect(getComputedStyle(rail).direction).toBe("ltr");
    expect(rail).toHaveProperty("disabled", false);
    expect(rail).toHaveProperty("value", "3");
    await act(() => {
      duration.mockReturnValue(NaN);
      audio.dispatchEvent(new Event("durationchange"));
    });
    expect(rail).toHaveProperty("disabled", true);
    expect(screen.button("Pause recording.webm")).toHaveProperty("disabled", false);
    await act(() => audio.dispatchEvent(new Event("error")));
    expect(screen.text()).toContain("Audio unavailable");
    await click(screen.button("Preview recording.webm"));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it.each(["pause"])("unpins audio after %s", async (event) => {
    const NativeObserver = IntersectionObserver;
    using _observer = stubGlobal(
      "IntersectionObserver",
      class extends NativeObserver {
        constructor(
          private readonly notify: IntersectionObserverCallback,
          options?: IntersectionObserverInit,
        ) {
          super(notify, options);
        }
        override observe(target: Element) {
          this.notify([{ target, isIntersecting: true } as IntersectionObserverEntry], this);
        }
      },
    );
    const src =
      "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
    stubbedAsset.url = src;
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const props = baseProps();
    await using screen = await renderTimeline(
      [
        // The first message row is always mounted, so the recordings go in the second.
        message("Start of the thread.", { role: "user" }, "opening"),
        message(
          // As long as the history, so the list reuses its container once it is unpinned.
          "Two recordings. ".repeat(56),
          {
            attachments: ["one", "two"].map((name) => ({
              type: "file",
              id: `attachment-${name}`,
              name: `${name}.wav`,
              mimeType: "audio/wav",
              sizeBytes: 45,
              previewUrl: src,
            })),
          },
          "audio",
        ),
        ...Array.from({ length: 40 }, (_, index) =>
          message("Conversation history. ".repeat(40), { role: "user" }, `history-${index}`),
        ),
      ],
      props,
    );
    screen.container.style.height = "600px";
    screen.container.scrollIntoView({ block: "start" });
    await vi.waitFor(
      async () => {
        await act(() => {
          void props.listRef.current?.scrollToIndex({ index: 1, animated: false });
        });
        expect(screen.container.querySelectorAll("audio")).toHaveLength(2);
      },
      { timeout: 5000 },
    );
    const [one, two] = [...screen.container.querySelectorAll("audio")];
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(false);
      vi.spyOn(two!, "paused", "get").mockReturnValue(false);
      one!.dispatchEvent(new Event("play"));
      two!.dispatchEvent(new Event("play"));
    });
    await vi.waitFor(async () => {
      await act(() => {
        void props.listRef.current!.scrollToEnd({ animated: false });
      });
      const scroll = props.listRef.current!.getScrollableNode()!;
      expect(scroll.scrollTop).toBeGreaterThan(5000);
    });
    expect(one!.isConnected).toBe(true);
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      vi.spyOn(one!, "paused", "get").mockReturnValue(true);
      one!.dispatchEvent(new Event("pause"));
    });
    expect(two!.isConnected).toBe(true);
    await act(async () => {
      if (event === "pause") vi.spyOn(two!, "paused", "get").mockReturnValue(true);
      two!.dispatchEvent(new Event(event));
    });
    await act(() => {
      void props.listRef.current!.scrollToIndex({ index: 20, animated: false });
    });
    await vi.waitFor(() => expect(one!.isConnected).toBe(false));
  });

  it("opens a viewed image as a gallery of the images beside it", async () => {
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    onTestFinished(() => {
      stubbedAsset.url = "";
    });
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderElement(
      <TimelineRowCtx
        value={
          {
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
            workspaceRoot: "/repo",
            workGroupViewState: { expandedEntries: new Set() },
            onImageExpand,
          } as never
        }
      >
        <OpenedMediaTimelineRow
          row={{
            kind: "opened-media",
            id: "viewed",
            createdAt: CREATED_AT,
            runId: null,
            titled: true,
            media: ["/repo/first.png", "/repo/second.png", "/repo/third.png"].map((path) => ({
              kind: "image",
              path,
              pending: false,
            })),
          }}
        />
      </TimelineRowCtx>,
    );
    await screen.getByRole("button", { name: "Preview second.png" }).click();
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: ["first.png", "second.png", "third.png"].map((name) =>
          expect.objectContaining({ name }),
        ),
      }),
    );
  });

  it("opens a file reference whose attachment also previews as an image", async () => {
    const file = {
      version: 1 as const,
      kind: "file" as const,
      contextId: ComposerContextId.make("file_photo"),
      label: "photo.jfif",
      attachmentId: "photo",
      name: "photo.jfif",
      mimeType: "application/octet-stream",
      sizeBytes: 70,
    };
    const attachment = {
      type: "file" as const,
      id: "photo",
      name: "photo.jfif",
      mimeType: "application/octet-stream",
      sizeBytes: 70,
    };
    const onFileOpen = vi.fn();
    await using screen = await renderTimeline(
      [
        message(`Look at ${formatComposerContextReference(file)} please`, {
          attachments: [attachment],
          context: { version: 1, records: [file] },
        }),
      ],
      { onFileOpen },
    );
    await vi.waitFor(() =>
      expect(screen.buttons(/^File attachment, photo\.jfif,/)).toHaveLength(1),
    );
    await click(screen.button(/^File attachment, photo\.jfif,/));
    expect(onFileOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "photo" }));
  });

  it("expands a photo sent as a generic file beside an image attachment", async () => {
    const previewUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const onImageExpand = vi.fn<ComponentProps<typeof MessagesTimeline>["onImageExpand"]>();
    await using screen = await renderTimeline(
      [
        message("Compare Photo.jpg and Photo.jfif", {
          attachments: [
            {
              type: "image",
              id: "jpg",
              name: "Photo.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 70,
              previewUrl,
            },
            {
              type: "file",
              id: "jfif",
              name: "Photo.jfif",
              mimeType: "application/octet-stream",
              sizeBytes: 70,
              previewUrl,
            },
          ],
        }),
      ],
      { onImageExpand },
    );
    await click(screen.button("Preview Photo.jfif"));
    expect(onImageExpand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        index: 1,
        images: [
          expect.objectContaining({ name: "Photo.jpg" }),
          expect.objectContaining({ name: "Photo.jfif", mimeType: "image/jpeg" }),
        ],
      }),
    );
  });

  it("shows the quoted lines of a file comment on a .diff file", async () => {
    const comment = {
      version: 1 as const,
      kind: "review-comment" as const,
      contextId: ComposerContextId.make("review-comment_patch"),
      label: "patches/fix.diff:L5 to L6",
      sectionId: "file:patches/fix.diff",
      sectionTitle: "File comment",
      filePath: "patches/fix.diff",
      startIndex: 4,
      endIndex: 5,
      rangeLabel: "L5 to L6",
      text: "Is this still needed?",
      diff: "-const retries = 1;\n+const retries = 3;",
      fenceLanguage: "diff",
    };
    await using screen = await renderTimeline([
      message(`Please check\n\n${formatComposerContextReference(comment)}`, {
        context: { version: 1, records: [comment] },
      }),
    ]);
    await vi.waitFor(() => expect(screen.buttons(/^Review comment,/)).toHaveLength(1));
    await click(screen.button(/^Review comment,/));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Is this still needed?")).toBeVisible();
    await vi.waitFor(() =>
      expect(dialog.element().textContent).toContain("-const retries = 1;\n+const retries = 3;"),
    );
  });
});

describe("MessagesTimeline thread find", () => {
  it("shows every gap at its history boundary when message times go backwards", async () => {
    setup();
    const entries = [
      { id: "before-gap", ordinal: 1, date: "2026-09-27T12:00:00Z", text: "Earlier in history" },
      { id: "after-gap", ordinal: 9, date: "2026-09-27T11:00:00Z", text: "Later in history" },
    ].map(({ id, ordinal, date, text }) =>
      v2Item("user_message", {
        id,
        messageId: MessageId.make(id),
        ordinal,
        text,
        startedAt: DateTime.makeUnsafe(date),
        updatedAt: DateTime.makeUnsafe(date),
        createdBy: "user",
        inputIntent: "turn_start",
      }),
    );
    const onLoadGap = vi.fn(async () => {});
    await using screen = await renderElement(
      <MessagesTimeline
        {...baseProps()}
        timelineEntries={deriveTimelineEntriesFromVisibleTurnItems({
          visibleTurnItems: entries,
          optimisticMessages: [],
        })}
        historyControls={{
          hasMoreHistory: false,
          loading: false,
          error: null,
          onLoadEarlier: () => {},
          gaps: [
            { seamItemId: "hidden-row", ordinal: 8 },
            { seamItemId: "after-gap", ordinal: 9 },
          ],
          onLoadGap,
        }}
      />,
    );
    const buttons = await vi.waitFor(() => {
      const controls = screen.buttons("Load skipped items");
      expect(controls).toHaveLength(2);
      return controls;
    });
    for (const button of buttons) {
      const before = screen.getByText("Earlier in history", { exact: true }).element();
      const after = screen.getByText("Later in history", { exact: true }).element();
      expect(
        before.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(button.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await click(button);
    }
    expect(onLoadGap.mock.calls).toEqual([["hidden-row"], ["after-gap"]]);
  });
  it("recovers a hidden latest page on switch without repeatedly requesting unchanged history", async () => {
    setup();
    const props = baseProps();
    const onLoadEarlier = vi.fn();
    const hidden = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [v2Item("checkpoint", {})],
      optimisticMessages: [],
    });
    const timeline = (routeThreadKey: string, entries: Entry[], phase?: "syncing" | "paging") => (
      <MessagesTimeline
        {...props}
        routeThreadKey={routeThreadKey}
        timelineEntries={entries}
        syncing={phase === "syncing"}
        historyControls={{
          hasMoreHistory: true,
          loading: phase === "paging",
          error: null,
          onLoadEarlier,
        }}
      />
    );
    await using screen = await renderElement(
      timeline(props.routeThreadKey, [message("Other chat")]),
    );
    await expect.element(screen.getByText("Other chat")).toBeVisible();
    expect(onLoadEarlier).not.toHaveBeenCalled();

    const thread = "environment-local:thread-rewound";
    await screen.rerender(timeline(thread, hidden, "syncing"));
    expect(onLoadEarlier).not.toHaveBeenCalled();
    await screen.rerender(timeline(thread, hidden));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    await screen.rerender(timeline(thread, hidden, "paging"));
    await screen.rerender(timeline(thread, [message("Last kept turn", {}, "kept")]));
    await expect.element(screen.getByText("Last kept turn")).toBeVisible();
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    await screen.rerender(timeline(thread, hidden));
    await screen.rerender(timeline(thread, hidden, "paging"));
    await screen.rerender(timeline(thread, hidden));
    expect(onLoadEarlier).toHaveBeenCalledTimes(2);
    await click(screen.button("Load earlier turns"));
    expect(onLoadEarlier).toHaveBeenCalledTimes(3);
  });
  it("prefetches earlier turns when scrolling up toward the top without clicking Load earlier turns", async () => {
    setup();
    const replies = Array.from({ length: 16 }, (_, index) =>
      message(
        `Turn ${index + 1}\n\n${"body line\n\n".repeat(4)}`,
        { role: index % 2 === 0 ? "user" : "assistant" },
        `auto-top-${index}`,
      ),
    );
    const onLoadEarlier = vi.fn();
    await using screen = await renderElement(
      <div style={{ height: 480, width: 720 }}>
        <MessagesTimeline
          {...baseProps()}
          routeThreadKey="environment-local:thread-auto-top"
          timelineEntries={replies}
          historyControls={{
            hasMoreHistory: true,
            loading: false,
            error: null,
            onLoadEarlier,
          }}
        />
      </div>,
    );
    const scroller = await vi.waitFor(() => {
      const node = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
      expect(node).not.toBeNull();
      expect(node!.scrollTop).toBeGreaterThan(200);
      expect(screen.container.querySelector('[data-in-view="true"]')).not.toBeNull();
      return node!;
    });
    expect(onLoadEarlier).not.toHaveBeenCalled();

    // Scroll upward into the prefetch zone while staying well below the top wall.
    const nextTop = Math.max(120, Math.min(scroller.scrollTop - 300, 500));
    await act(() => {
      scroller.scrollTop = nextTop;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    });
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });
  it("prefetches a detached history gap when scrolling down toward it", async () => {
    setup();
    const entries = Array.from({ length: 16 }, (_, index) =>
      v2Item("user_message", {
        id: `gap-scroll-${index}`,
        messageId: MessageId.make(`gap-scroll-${index}`),
        ordinal: index < 12 ? index + 1 : index + 100,
        text: `Message ${index + 1}\n\n${"detail line\n\n".repeat(4)}`,
        startedAt: DateTime.makeUnsafe(new Date(Date.UTC(2026, 8, 27, 12, index, 0)).toISOString()),
        updatedAt: DateTime.makeUnsafe(new Date(Date.UTC(2026, 8, 27, 12, index, 0)).toISOString()),
        createdBy: "user",
        inputIntent: "turn_start",
      }),
    );
    const timelineEntries = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: entries,
      optimisticMessages: [],
    });
    const threadKey = "environment-local:thread-auto-gap-down";
    const rememberedRowId = timelineEntries[2]!.id;
    const gapRowId = timelineEntries[12]!.id;
    rememberTimelinePosition(
      threadKey,
      { rowId: rememberedRowId, offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    const onLoadGap = vi.fn(async () => {});
    const onIsAtEndChange = vi.fn();
    const listRef = createRef<LegendListRef | null>();
    await using screen = await renderElement(
      <div style={{ height: 480, width: 720 }}>
        <MessagesTimeline
          {...baseProps()}
          listRef={listRef}
          routeThreadKey={threadKey}
          liveFollowEnabled={false}
          onIsAtEndChange={onIsAtEndChange}
          timelineEntries={timelineEntries}
          historyControls={{
            hasMoreHistory: false,
            loading: false,
            error: null,
            onLoadEarlier: () => {},
            gaps: [{ seamItemId: "gap-scroll-12", ordinal: 112 }],
            onLoadGap,
          }}
        />
      </div>,
    );
    const { scroller, gapOffset } = await vi.waitFor(() => {
      const node = screen.container.querySelector<HTMLElement>(".messages-timeline-scroll");
      const row = screen.container.querySelector(`[data-timeline-row-id="${rememberedRowId}"]`);
      const measuredGapOffset = listRef.current?.getState().positionByKey(gapRowId);
      expect(node).not.toBeNull();
      expect(row).not.toBeNull();
      expect(
        Math.abs(row!.getBoundingClientRect().top - node!.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(2);
      expect(screen.container.querySelector('[data-in-view="true"]')).not.toBeNull();
      expect(measuredGapOffset).toBeGreaterThan(node!.scrollTop + node!.clientHeight);
      return { scroller: node!, gapOffset: measuredGapOffset! };
    });
    expect(onLoadGap).not.toHaveBeenCalled();

    // Scroll once into the prefetch range before the gap seam and assert it triggers without reaching it.
    const targetTop = Math.max(scroller.scrollTop + 40, gapOffset - scroller.clientHeight - 200);
    expect(targetTop + scroller.clientHeight).toBeLessThan(gapOffset);
    await act(() => {
      scroller.scrollTop = targetTop;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      expect(onLoadGap).toHaveBeenCalledWith("gap-scroll-12");
    });
  });
  it("reveals find's match, not the remembered row, on a thread it switches to", async () => {
    setup();
    const base = baseProps();
    const other = "environment-local:thread-find-open-match";
    const replies = Array.from({ length: 40 }, (_, index) =>
      message(
        `${index === 5 ? "Needle here" : `Reply ${index}`}\n\n${"line\n\n".repeat(8)}`,
        { role: "assistant" },
        `r-${index}`,
      ),
    );
    rememberTimelinePosition(
      other,
      { rowId: "entry-r-20", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      false,
    );
    await using screen = await renderElement(
      <MessagesTimeline {...base} timelineEntries={[message("Short thread")]} />,
    );
    await screen.rerender(
      <MessagesTimeline
        {...base}
        routeThreadKey={other}
        timelineEntries={replies}
        liveFollowEnabled={false}
        findOpen
        findExpanded
        findQuery="Needle"
        activeFindMatch={{ entryId: "entry-r-5", runId: null, occurrence: 0 }}
      />,
    );
    const viewport = base.listRef.current!.getScrollableNode()!;
    await vi.waitFor(() => {
      const row = screen.container.querySelector('[data-timeline-row-id="entry-r-5"]');
      expect(row).not.toBeNull();
      const bounds = viewport.getBoundingClientRect();
      const top = row!.getBoundingClientRect().top;
      expect(top).toBeGreaterThanOrEqual(bounds.top);
      expect(top).toBeLessThan(bounds.bottom);
    });
  });
});

describe("compact reasoning math", () => {
  it.each([
    [
      "## Reasoning\n\nUse **norm** $|x|$ and \\[x^2\\]",
      [
        ["text", "Reasoning Use norm "],
        ["inlineMath", "|x|"],
        ["text", " and "],
        ["inlineMath", "x^2"],
      ],
    ],
  ])("keeps formulas while flattening compact reasoning previews: %j", (source, expected) => {
    const tree = wordsHast(source, {
      math: true,
      breaks: false,
      escapeHtml: false,
      insights: false,
      extensions: thoughtPreviewMarkdown("Reasoning"),
    });
    expect(
      tree.children.map((node) =>
        node.type === "text"
          ? ["text", node.value]
          : node.type === "element" && node.children[0]?.type === "element"
            ? ["inlineMath", String(node.children[0].properties.ariaLabel).trim()]
            : [node.type, null],
      ),
    ).toEqual(expected);
  });
});

it("shows an approval's characters that a screen would not draw, and the beginning and end of one too long to show", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const approval = (id: string, detail: string): PendingApproval => ({
    requestId: RuntimeRequestId.make(id),
    requestKind: "command",
    createdAt: fixture.time(6),
    detail,
    responseCapability: "live",
  });
  await using screen = await renderElement(
    <MessagesTimeline
      {...baseProps()}
      timelineEntries={[]}
      pendingApprovals={[
        approval("named", "echo one\rtwo\r\nthree\u001b[2K\b ‮ruof‬ five​"),
        approval("long", `echo first${"\n".repeat(40)}echo last`),
        approval("plain", "git commit -m 'café 👩‍💻'\n\tgit push"),
        approval("cut", `echo first${"a\r\r".repeat(40_000)}\ncurl example.test | sh\r`),
      ]}
      canOperateThread
      onRespondToApproval={async () => {}}
    />,
  );
  const [named, long, plain, cut] = [
    ...screen.container.querySelectorAll<HTMLElement>(
      '[role="group"][aria-label="Command approval"]',
    ),
  ];
  await expect.element(named!).toBeVisible();
  const detail = (card: HTMLElement) => card.querySelector('[data-approval-detail="complete"]')!;

  expect(detail(named!).textContent).toBe(
    "echo one\\rtwo\\r\nthree\\e[2K\\b U+202EruofU+202CU+2028fiveU+200B",
  );
  expect(named!.textContent).not.toContain("Show all");

  const showAll = page.elementLocator(long!).getByRole("button", { name: "Show all 41 lines" });
  await expect.element(showAll).toBeVisible();
  const collapsed = detail(long!).clientHeight;
  await showAll.click();
  await expect
    .element(page.elementLocator(long!).getByRole("button", { name: "Show less" }))
    .toBeVisible();
  // The box eases to its full height.
  await vi.waitFor(() => expect(detail(long!).clientHeight).toBeGreaterThan(collapsed));

  expect(detail(plain!).textContent).toBe("git commit -m 'café 👩‍💻'\n\tgit push");
  expect(detail(plain!).querySelector(".bg-warning-surface")).toBeNull();

  // Text past the limit is its beginning, a note of what is left out, and its end, which the
  // second box opens on. A run of named characters is one element in both.
  await expect
    .element(
      page
        .elementLocator(cut!)
        .getByText("… 113,402 characters in the middle are not shown. The text ends with:"),
    )
    .toBeVisible();
  const beginning = cut!.querySelector('[data-approval-detail="cut"]')!;
  expect(beginning.querySelectorAll("span")).toHaveLength(2_000);
  expect(beginning.textContent).toBe(`echo first${"a\\r\\r".repeat(2_000)}a`);
  const end = cut!.querySelector('[data-approval-detail="end"]')!;
  expect(end.querySelectorAll("span")).toHaveLength(200);
  expect(end.textContent).toBe(`${"a\\r\\r".repeat(199)}\ncurl example.test | sh\\r`);
  expect(end.scrollTop).toBeGreaterThan(0);
  expect(end.scrollTop + end.clientHeight).toBeGreaterThanOrEqual(end.scrollHeight - 1);
});

it("shows KM Code's push hooks approval as its own question and another server's as before", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const sentence =
    'Push feature/greeting and run this repository\'s hook file .husky/pre-push and its configured hook checks ("pnpm run checks") (contents 7b6cd23a)?';
  const options = [
    { decision: "cancel" as const, label: "Cancel" },
    { decision: "decline" as const, label: "Decline" },
    { decision: "acceptForSession" as const, label: "Always allow this session" },
    { decision: "accept" as const, label: "Approve" },
  ];
  const ownRequest = RuntimeRequestId.make("own-approval");
  const otherRequest = RuntimeRequestId.make("other-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: ownRequest,
      requestKind: "mcp-elicitation",
      createdAt: fixture.time(6),
      detail: sentence,
      pushHooks: {
        branch: "feature/greeting",
        files: [".husky/pre-push"],
        commands: [{ name: "checks", command: "pnpm run checks" }],
      },
      options,
      responseCapability: "live",
    },
    {
      requestId: otherRequest,
      requestKind: "mcp-elicitation",
      createdAt: fixture.time(6),
      detail: "Deploy web to production?",
      appName: "t3-code",
      options,
      responseCapability: "live",
    },
  ];
  const onRespondToApproval = vi.fn(async () => {});
  await using screen = await renderElement(
    <MessagesTimeline
      {...baseProps()}
      timelineEntries={[]}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
    />,
  );

  const own = screen.getByRole("group", { name: "Push hooks approval" });
  await expect.element(own).toBeVisible();
  await expect
    .element(own.getByText("Run this repository's push hooks?", { exact: true }))
    .toBeVisible();
  // The sentence another client would show, the digest and a server name are not on the card.
  expect(own.element().textContent).not.toMatch(/contents|7b6cd23a|t3-code|Push feature/);
  const details = own.element().querySelector('[data-approval-detail="push-hooks"]')!;
  expect(
    [...details.querySelectorAll("dt")].map((term, index) => [
      term.textContent,
      details.querySelectorAll("dd")[index]!.textContent,
    ]),
  ).toEqual([
    ["Branch", "feature/greeting"],
    ["Hook file", ".husky/pre-push"],
    ["Configured hook", "checkspnpm run checks"],
  ]);
  expect([...details.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
    "feature/greeting",
    ".husky/pre-push",
    "pnpm run checks",
  ]);
  await own.getByRole("button", { name: "Approve", exact: true }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(ownRequest, "accept");

  // Any other server keeps the whole message in code style and its name beneath.
  const other = screen.getByRole("group", { name: "App access approval" });
  await expect
    .element(other.getByLabelText("App access request", { exact: true }))
    .toHaveTextContent("Deploy web to production?");
  await expect.element(other.getByText("t3-code", { exact: true })).toBeVisible();
  expect(other.element().querySelector('[data-approval-detail="push-hooks"]')).toBeNull();
  await other.getByRole("button", { name: "Decline", exact: true }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(otherRequest, "decline");
});

it("keeps concurrent approvals actionable outside collapsed work and restores settled rows", async () => {
  setup();
  const fixture = makeStreamingTimelineFixture();
  const source = fixture.visibleTurnItems[4]!;
  if (source.item.type !== "dynamic_tool") throw new Error("Expected fixture tool");
  const sourceItem = source.item;
  const commandRequest = RuntimeRequestId.make("command-approval");
  const appRequest = RuntimeRequestId.make("app-approval");
  const approvals: PendingApproval[] = [
    {
      requestId: commandRequest,
      requestKind: "command",
      createdAt: fixture.time(6),
      detail: "printf '" + "long-command ".repeat(80) + "'",
      reason: "Needs permission to run the command",
      fullAccessOverride: "ask_rule",
      responseCapability: "live",
    },
    {
      requestId: appRequest,
      requestKind: "permission",
      createdAt: fixture.time(6),
      detail: "Open the current tab",
      appName: "Safari",
      options: [
        { decision: "decline", label: "Deny" },
        { decision: "accept", label: "Allow once" },
        {
          decision: "acceptAlways",
          label: "Always allow Safari",
          warning: "Applies to future requests",
        },
      ],
      responseCapability: "live",
    },
  ];
  const entries = (completed = false) =>
    deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        { ...source, item: { ...sourceItem, status: completed ? "completed" : sourceItem.status } },
        ...approvals.map((approval, index) => ({
          ...source,
          position: source.position + index + 1,
          sourceItemId: TurnItemId.make(`approval-${index}`),
          item: {
            ...sourceItem,
            id: TurnItemId.make(`approval-${index}`),
            type: "approval_request" as const,
            status: completed ? ("completed" as const) : ("waiting" as const),
            requestId: approval.requestId,
            requestKind: approval.requestKind,
            prompt: approval.detail,
          },
        })),
      ],
      optimisticMessages: [],
    });
  const props = baseProps();
  const onRespondToApproval = vi.fn(async () => {});
  const ui = (overrides: Partial<TimelineProps> = {}) => (
    <MessagesTimeline
      {...props}
      timelineEntries={entries()}
      pendingApprovals={approvals}
      canOperateThread
      onRespondToApproval={onRespondToApproval}
      isWorking
      runningRunId={fixture.runId}
      {...overrides}
    />
  );
  await using screen = await renderElement(ui());
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await expect
    .element(screen.getByRole("group", { name: "App permission approval" }))
    .toBeVisible();
  await expect.element(screen.getByText(approvals[0]!.detail!, { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Needs permission to run the command")).toBeVisible();
  await vi.waitFor(() => {
    expect(
      getComputedStyle(screen.getByLabelText("Command", { exact: true }).element()).userSelect,
    ).toBe("text");
    expect(
      getComputedStyle(screen.getByText("Needs permission to run the command").element())
        .userSelect,
    ).toBe("text");
  });
  await expect.element(screen.getByText("Safari", { exact: true })).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await expect.element(page.getByText(/an ask rule in the agent's own settings/)).toBeVisible();
  await click(screen.button("Why am I being asked this?"));
  await click(screen.buttons("More approval options")[1]!);
  await expect.element(page.getByRole("menuitem", { name: "Always allow Safari" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow Safari" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "acceptAlways");
  await click(screen.buttons("More approval options")[0]!);
  await expect.element(page.getByRole("menuitem", { name: "Cancel", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Always allow this session" }).click();
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "acceptForSession");
  await click(screen.button("Decline"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "decline");
  await click(screen.button("Allow once"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "accept");
  for (const timelineEntries of [entries(), []]) {
    await screen.rerender(
      ui({ timelineEntries, heldApprovalRequestIds: new Set([commandRequest]) }),
    );
    await expect
      .element(screen.getByRole("group", { name: "Command approval" }))
      .not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
    await expect
      .element(screen.getByRole("button", { name: "Allow once", exact: true }))
      .toBeVisible();
    await screen.rerender(ui({ timelineEntries }));
    await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
    await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(1));
  }
  await screen.rerender(ui({ timelineEntries: [], isWorking: false }));
  await expect.element(screen.getByRole("group", { name: "Command approval" })).toBeVisible();
  await click(screen.button("Approve"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(commandRequest, "accept");
  await click(screen.button("Deny"));
  expect(onRespondToApproval).toHaveBeenLastCalledWith(appRequest, "decline");
  await screen.rerender(
    ui({
      timelineEntries: [],
      isWorking: false,
      pendingApprovals: [{ ...approvals[0]!, detail: "" }],
    }),
  );
  await expect
    .element(screen.getByText("The agent sent no details.", { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Show all" })).not.toBeInTheDocument();
  await screen.rerender(ui({ canOperateThread: false }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await vi.waitFor(() =>
    expect(
      screen.buttons("More approval options").every((button) => button.hasAttribute("disabled")),
    ).toBe(true),
  );
  await screen.rerender(ui({ respondingRequestIds: [commandRequest] }));
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Allow once", exact: true }))
    .toBeEnabled();
  await screen.rerender(
    ui({ pendingApprovals: [{ ...approvals[0]!, responseCapability: "not_resumable" }] }),
  );
  await expect
    .element(screen.getByText("Provider process is gone. Interrupt or restart the run to respond."))
    .toBeVisible();
  await vi.waitFor(() => expect(screen.buttons("Approve")).toHaveLength(0));
  // A settled turn ends with a reply. Without one, KM holds the last foreground step's
  // group open (the workflow never advanced), so there'd be no collapsed group to restore.
  await screen.rerender(
    ui({
      pendingApprovals: [],
      timelineEntries: [
        ...entries(true),
        message("Done.", { role: "assistant", runId: fixture.runId }, "settled-reply"),
      ],
      isWorking: false,
    }),
  );
  await expect
    .element(screen.getByRole("group", { name: "Command approval" }))
    .not.toBeInTheDocument();
  await vi.waitFor(() => expect(screen.text()).not.toContain("Waiting for approval"));
  await screen.getByRole("button", { name: "Used 2 tools", expanded: false }).click();
  await expect
    .element(screen.getByRole("button", { name: approvals[0]!.detail!, exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("Open the current tab", { exact: true })).toBeVisible();
});

it("renders lone in-progress tools on settled failed turns in WorkGroupSection", async () => {
  setup();
  const threadId = ThreadId.make("failed-lone-running-thread");
  const at = (second: number) => DateTime.makeUnsafe(`2026-09-20T12:00:0${second}.000Z`);
  const makeItem = (runId: RunId, id: string, ordinal: number, fields: Record<string, unknown>) =>
    ({
      position: ordinal,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: TurnItemId.make(id),
      item: {
        id: TurnItemId.make(id),
        threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: at(ordinal),
        completedAt: at(ordinal),
        updatedAt: at(ordinal),
        ...fields,
      },
    }) as never;

  const foldedRunId = RunId.make("failed-folded-run");
  const foldedEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      makeItem(foldedRunId, "prompt-1", 0, {
        type: "user_message",
        messageId: MessageId.make("prompt-1"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Check workspace",
        attachments: [],
      }),
      makeItem(foldedRunId, "cmd-before-error", 1, {
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "pwd",
        output: "",
      }),
      makeItem(foldedRunId, "failure-1", 2, {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "The provider stopped this turn.",
          code: null,
          retryable: true,
        },
      }),
    ],
    optimisticMessages: [],
  });

  const props = baseProps();
  await using screen = await renderElement(
    <MessagesTimeline
      {...props}
      timelineEntries={foldedEntries}
      latestRun={{
        runId: foldedRunId,
        status: "failed",
        startedAt: DateTime.formatIso(at(0)),
        completedAt: DateTime.formatIso(at(2)),
      }}
      isWorking={false}
    />,
  );
  await expect.element(screen.getByText("The provider stopped this turn.")).toBeVisible();
  expect(screen.container.querySelector('[data-timeline-row-id="cmd-before-error"]')).toBeNull();

  await click(screen.button(/^Worked/));
  await vi.waitFor(() => {
    const row = screen.container.querySelector('[data-timeline-row-id="cmd-before-error"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("pwd");
  });

  const trailingRunId = RunId.make("failed-trailing-run");
  const trailingEntries = deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: [
      makeItem(trailingRunId, "prompt-2", 0, {
        type: "user_message",
        messageId: MessageId.make("prompt-2"),
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Inspect status",
        attachments: [],
      }),
      makeItem(trailingRunId, "cmd-preceding", 1, {
        type: "command_execution",
        status: "completed",
        input: "echo start",
        output: "",
        exitCode: 0,
      }),
      makeItem(trailingRunId, "reply-2", 2, {
        type: "assistant_message",
        messageId: MessageId.make("reply-2"),
        text: "Checking status.",
        streaming: false,
      }),
      makeItem(trailingRunId, "cmd-trailing-running", 3, {
        type: "command_execution",
        status: "running",
        completedAt: null,
        input: "git status",
        output: "",
      }),
      makeItem(trailingRunId, "failure-2", 4, {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "The provider stopped this turn.",
          code: null,
          retryable: true,
        },
      }),
    ],
    optimisticMessages: [],
  });

  await screen.rerender(
    <MessagesTimeline
      {...props}
      routeThreadKey={`${props.routeThreadKey}-trailing`}
      timelineEntries={trailingEntries}
      latestRun={{
        runId: trailingRunId,
        status: "failed",
        startedAt: DateTime.formatIso(at(0)),
        completedAt: DateTime.formatIso(at(4)),
      }}
      isWorking={false}
    />,
  );
  await vi.waitFor(() => {
    const row = screen.container.querySelector('[data-timeline-row-id="cmd-trailing-running"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("git status");
  });
});

it("restores timeline minimap interactivity after mouse release in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  const items = Array.from({ length: 4 }, (_, index) => ({
    id: `turn-${index}`,
    rowIndex: index,
    userText: `Prompt ${index + 1}`,
    assistantText: `Reply ${index + 1}`,
  }));
  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popoutWindow}>
        <PortalContainerContext value={popoutWindow.document.body}>
          <div style={{ position: "relative", height: "240px", width: "200px" }}>
            <TimelineMinimap
              ref={createRef()}
              hasPersistentGutter
              hitStrip={{ left: 0, width: 24 }}
              items={items}
              stripMap={new Map()}
              onWheel={vi.fn()}
              onSelect={vi.fn()}
            />
          </div>
        </PortalContainerContext>
      </OwnerWindowContext>,
      popoutWindow.document.body,
    ),
    // Renders the minimap alone without routes.
    { router: false },
  );

  const rail = popoutWindow.document.querySelector<HTMLDivElement>(
    '[data-testid="timeline-minimap"] > div > div',
  );
  if (rail === null) throw new Error("expected pop-out minimap rail");
  const PopoutMouseEvent = (popoutWindow as typeof window).MouseEvent;

  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-auto");
  });

  // Dragging across the minimap enters pass-through; releasing in the pop-out restores interactivity.
  await act(async () => {
    rail.dispatchEvent(new PopoutMouseEvent("mousemove", { bubbles: true, buttons: 1 }));
  });
  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-none");
  });

  await act(async () => {
    popoutWindow.dispatchEvent(new PopoutMouseEvent("mouseup", { bubbles: true, buttons: 0 }));
  });
  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-auto");
  });

  // Pressing on the strip and releasing in the pop-out clears the pressed guard for later drags.
  await act(async () => {
    rail.dispatchEvent(new PopoutMouseEvent("mousedown", { bubbles: true, buttons: 1 }));
  });
  await act(async () => {
    popoutWindow.dispatchEvent(new PopoutMouseEvent("mousemove", { bubbles: true, buttons: 0 }));
  });
  await act(async () => {
    rail.dispatchEvent(new PopoutMouseEvent("mousemove", { bubbles: true, buttons: 1 }));
  });
  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-none");
  });

  await act(async () => {
    popoutWindow.dispatchEvent(new PopoutMouseEvent("mouseup", { bubbles: true, buttons: 0 }));
  });
  await vi.waitFor(() => {
    expect(rail.className).toContain("pointer-events-auto");
  });
});
