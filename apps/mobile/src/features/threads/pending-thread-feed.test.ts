import { MarkdownReveals } from "../../native/markdownReveal";
import { describe, expect, it } from "vite-plus/test";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import {
  appendAcceptedThreadMessages,
  appendPendingThreadMessages,
  createPendingTurnAppender,
  createThreadFeedGrouping,
  TranscriptArrivals,
  selectMessagesJoiningQueue,
  selectPendingAcknowledgedMessages,
} from "./pending-thread-feed";

const pending = (id: string): QueuedThreadMessage => ({
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make(id),
  commandId: CommandId.make(id),
  text: id,
  attachments: [],
  createdAt: "2026-09-06T10:00:00.000Z",
});

describe("selectMessagesJoiningQueue", () => {
  const queued = { ...pending("queued"), dispatchMode: "queue" as const };
  const thread = { busy: true, connected: true, retryingMessageIds: {}, queuedRuns: [] };

  it("takes only sends the running turn will hold", () => {
    const steered = { ...pending("steered"), dispatchMode: "steer" as const };
    expect(selectMessagesJoiningQueue([steered, queued], thread)).toEqual([queued]);
  });

  it.each([
    ["the thread is idle", { busy: false }],
    ["the phone is offline", { connected: false }],
    ["the send failed", { retryingMessageIds: { queued: true as const } }],
    ["the queue already lists it", { queuedRuns: [{ message: { id: "queued" } }] }],
  ])("leaves the message alone when %s", (_, change) => {
    expect(selectMessagesJoiningQueue([queued], { ...thread, ...change })).toEqual([]);
  });
});

describe("transcript insertions", () => {
  const group = createThreadFeedGrouping();
  const rows = (...ordinals: number[]) =>
    group(
      ordinals.map((ordinal) => ({
        type: "run-fold" as const,
        id: String(ordinal),
        runId: RunId.make(String(ordinal)),
        label: "Worked",
        expanded: false,
        createdAt: "2026-09-06T10:00:00.000Z",
        historyEndOrdinal: ordinal,
      })),
      {},
    );

  it("never animates first paint, paged-in history, remounts, or a reopened fold", () => {
    const feed = new TranscriptArrivals();
    const initial = rows(4, 5);
    feed.commit(initial, true);
    expect(feed.index(initial, 1)).toBeNull();
    const next = rows(3, 4, 5, 6, 7);
    expect(feed.index(next, 0)).toBeNull();
    expect(feed.index(next, 4)).toBe(1);
    feed.mounted("7");
    feed.commit(next, true);
    expect(feed.index(next, 0)).toBeNull();
    expect(feed.index(next, 3)).toBe(0);
    expect(feed.index(next, 4)).toBeNull();
    feed.mounted("6");
    feed.commit(initial, true);
    feed.commit(next, true);
    expect(feed.index(next, 3)).toBeNull();
  });

  it("hands off a visible wait once, even if the list mounts the step a commit later", () => {
    const feed = new TranscriptArrivals();
    const runId = RunId.make("run");
    const [wait] = group([{ type: "thinking", id: "wait", runId, createdAt: "" }], {});
    if (wait?.type !== "thinking") throw new Error("Missing wait");
    const messages = appendPendingThreadMessages([], [], [pending("a"), pending("b")]);
    const answer = group(
      messages.map((row) => {
        if (row.type !== "message") throw new Error("Missing message");
        return { ...row, message: { ...row.message, role: "assistant" as const, runId } };
      }),
      {},
    );
    feed.commit([wait], true);
    expect(feed.replacesWait(answer[0]!, 0)).toBeNull();
    feed.showWait(0, wait);
    expect(feed.replacesWait(answer[0]!, 0)).toBe(wait);
    expect(feed.replacesWait(answer[1]!, 1)).toBeNull();
    feed.commit(answer, false);
    expect(feed.replacesWait(answer[0]!, 0)).toBe(wait);
    feed.mounted("a");
    expect(feed.replacesWait(answer[0]!, 0)).toBeNull();
  });

  it("opens a new wait below prose without reusing the cell that covers its first line", () => {
    const options = { separateWaitSlots: true };
    const runId = RunId.make("run");
    const thinking = { type: "thinking" as const, id: "wait", runId, createdAt: "" };
    const [message] = appendPendingThreadMessages([], [], [pending("reply")]);
    if (message?.type !== "message") throw new Error("Missing message");
    const prose = {
      ...message,
      message: { ...message.message, role: "assistant" as const, runId },
    };
    const [wait] = group([thinking], options);
    if (wait?.type !== "thinking") throw new Error("Missing wait");
    const feed = new TranscriptArrivals();
    feed.commit([wait], true);
    feed.showWait(0, wait);
    const next = group([prose, thinking], options);
    feed.commit(next, true);
    expect(feed.replacesWait(next[0]!, 0)).toBe(wait);
    expect(next[1]?.id).not.toBe(wait.id);
    expect(group([...rows(1), prose, thinking], options)[2]).toBe(next[1]);
  });

  it("does not carry a previous turn's wait through history", () => {
    const feed = new TranscriptArrivals();
    const [wait] = group(
      [{ type: "thinking", id: "wait", runId: RunId.make("old"), createdAt: "" }],
      {},
    );
    if (wait?.type !== "thinking") throw new Error("Missing wait");
    feed.commit([wait], true);
    feed.showWait(0, wait);
    const [row] = appendPendingThreadMessages([], [], [pending("answer")]);
    if (row?.type !== "message") throw new Error("Missing message");
    const next = group(
      [
        {
          ...row,
          message: { ...row.message, role: "assistant" as const, runId: RunId.make("new") },
        },
      ],
      {},
    );
    expect(feed.replacesWait(next[0]!, 0)).toBeNull();
  });

  it("reveals a final packet arriving with the end of a run exactly once", () => {
    const feed = new TranscriptArrivals();
    feed.commit(rows(1), true);
    const finished = rows(1, 2);
    feed.commit(finished, false);
    expect(feed.index(finished, 1)).toBe(0);
    feed.mounted("2");
    expect(feed.index(finished, 1)).toBeNull();
    feed.commit(rows(1, 2, 3), false);
    expect(feed.index(rows(1, 2, 3), 2)).toBeNull();
  });
});

describe("reply completion", () => {
  it("waits for every native document in a turn, retiring each just once on end or unmount", () => {
    const reveals = new MarkdownReveals();
    const run = RunId.make("a");
    const states: boolean[] = [];
    const unsubscribe = reveals.subscribe(() => states.push(reveals.active(run)));
    const finish = reveals.begin(run);
    const unmount = reveals.begin(run);
    expect(reveals.active(RunId.make("b"))).toBe(false);
    unmount();
    unmount();
    expect(reveals.active(run)).toBe(true);
    finish();
    unsubscribe();
    reveals.begin(null)();
    expect(states).toEqual([true, false]);
  });
});

describe("pending timeline messages", () => {
  it("keeps unchanged row identities while text streams and updates adjacent grouping", () => {
    const group = createThreadFeedGrouping();
    const [first, second, third] = appendPendingThreadMessages(
      [],
      [],
      [pending("first"), pending("second"), pending("third")],
    );
    if (first?.type !== "message" || second?.type !== "message" || third?.type !== "message") {
      throw new Error("Expected message rows");
    }
    const reply = {
      ...third,
      id: "reply",
      message: { ...third.message, role: "assistant" as const, text: "start" },
    };
    const initial = group([first, second, reply], {});
    const streamed = group(
      [first, second, { ...reply, message: { ...reply.message, text: "streamed" } }],
      {},
    );
    expect(streamed[0]).toBe(initial[0]);
    expect(streamed[1]).toBe(initial[1]);
    expect(streamed[2]).not.toBe(initial[2]);
    const appended = group([first, second, third, reply], {});
    expect(appended[0]).toBe(initial[0]);
    expect(appended[1]).not.toBe(initial[1]);
    expect(appended[1]?.userMessageGrouping.groupedWithNext).toBe(true);
    expect(appended[2]?.userMessageGrouping.groupedWithPrevious).toBe(true);
    const removed = group([first, second, reply], {});
    expect(removed[1]?.userMessageGrouping.groupedWithNext).toBe(false);
    const steer = {
      ...second,
      message: { ...second.message, inputIntent: "promoted_queued_to_steer" as const },
    };
    const singleSteer = group([first, steer], {});
    const steers = group(
      [{ ...first, message: { ...first.message, inputIntent: "steer" } }, steer],
      {},
    );
    expect(steers[1]?.userMessageGrouping.continuesSteer).toBe(true);
    expect(singleSteer[1]?.userMessageGrouping.continuesSteer).toBe(false);
    expect(steers[1]).not.toBe(singleSteer[1]);
  });

  it("moves the assistant footer when a later answer arrives in the same run", () => {
    const group = createThreadFeedGrouping();
    const [prompt] = appendPendingThreadMessages([], [], [pending("prompt")]);
    if (prompt?.type !== "message") throw new Error("Expected a prompt");
    const runId = RunId.make("run");
    const answer = (id: string) => ({
      type: "message" as const,
      id,
      createdAt: prompt.createdAt,
      message: { ...prompt.message, role: "assistant" as const, id: MessageId.make(id), runId },
    });
    const first = answer("first");
    const last = answer("last");
    const initial = group([prompt, first], {});
    const feed = [prompt, first, last];
    const appended = group(feed, {});
    expect(appended[0]).toBe(initial[0]);
    expect(appended[1]).not.toBe(initial[1]);
    expect(initial[1]?.terminalAssistant).toBe(true);
    expect(appended[1]?.terminalAssistant).toBe(false);
    expect(appended[2]?.terminalAssistant).toBe(true);

    const folded = group([prompt, first], { unfoldedFeed: feed });
    expect(folded[1]).toBe(appended[1]);
    const failed = group(feed, { failedRunIds: new Set([runId]) });
    expect(failed[1]).toBe(appended[1]);
    expect(failed[2]).not.toBe(appended[2]);
    expect(failed[2]?.failedRun).toBe(true);
  });

  it("keeps the assistant footer on the answer when an async message follows it", () => {
    const group = createThreadFeedGrouping();
    const [prompt] = appendPendingThreadMessages([], [], [pending("prompt")]);
    if (prompt?.type !== "message") throw new Error("Expected a prompt");
    const now = DateTime.makeUnsafe(prompt.createdAt);
    const reply = (id: string, delivery?: "async") => ({
      ...prompt,
      id,
      message: {
        ...prompt.message,
        role: "assistant" as const,
        id: MessageId.make(id),
        runId: RunId.make("run"),
        projectedItem: {
          position: 0,
          visibility: "local" as const,
          sourceThreadId: ThreadId.make("thread"),
          sourceItemId: TurnItemId.make(id),
          item: {
            id: TurnItemId.make(id),
            type: "assistant_message" as const,
            threadId: ThreadId.make("thread"),
            runId: RunId.make("run"),
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            messageId: MessageId.make(id),
            status: "completed" as const,
            title: null,
            text: id,
            streaming: false,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            ...(delivery ? { delivery } : {}),
          },
        },
      },
    });
    const rows = group([prompt, reply("answer"), reply("note", "async")], {});
    expect(rows.map((row) => row.terminalAssistant)).toEqual([false, true, false]);
  });

  it("gives the last reply to each prompt the footer when imported replies have no run", () => {
    const group = createThreadFeedGrouping();
    const [first, second] = appendPendingThreadMessages(
      [],
      [],
      [pending("first"), pending("second")],
    );
    if (first?.type !== "message" || second?.type !== "message") {
      throw new Error("Expected prompts");
    }
    const reply = (id: string) => ({
      type: "message" as const,
      id,
      createdAt: first.createdAt,
      message: {
        ...first.message,
        role: "assistant" as const,
        id: MessageId.make(id),
        runId: null,
      },
    });
    const rows = group(
      [first, reply("progress"), reply("first-answer"), second, reply("second-answer")],
      {},
    );
    expect(rows.filter((row) => row.terminalAssistant).map((row) => row.id)).toEqual([
      "first-answer",
      "second-answer",
    ]);
  });

  it("marks the synthetic creation prompt pending without duplicating it", () => {
    const queued = {
      ...pending("creation"),
      creation: {
        projectId: ProjectId.make("project"),
        workspaceMode: "local" as const,
        branch: "main",
        worktreePath: null,
      },
    };
    const prompt = appendPendingThreadMessages([], [], [queued])[0]!;
    const synthetic = { ...prompt, pendingMessage: undefined };
    const result = appendPendingThreadMessages([synthetic], [synthetic], [queued]);
    expect(result).toHaveLength(1);
    expect(result[0]?.pendingMessage).toEqual(queued);
    expect(result[0]?.acknowledged).toBe(false);

    // An audio-only prompt has no text to anchor before the server lists its recording.
    const accepted = appendAcceptedThreadMessages([], [queued], queued);
    expect(accepted.map((entry) => entry.id)).toEqual([queued.messageId]);
    expect(accepted[0]?.pendingMessage).toBe(queued);
    expect(accepted[0]?.acknowledged).toBe(true);
  });

  it("keeps pending messages after newer agent activity in queue order", () => {
    const activity = {
      type: "thinking",
      runId: null,
      id: "thinking",
      createdAt: "2026-09-06T11:00:00.000Z",
    } as const;
    const entries = appendPendingThreadMessages(
      [activity],
      [],
      [pending("first"), pending("second")],
    );
    expect(entries.map((entry) => entry.id)).toEqual(["thinking", "first", "second"]);
    expect(entries[1]?.pendingMessage?.text).toBe("first");
  });

  it("reuses the message id and suppresses the pending copy when delivery appears", () => {
    const queued = pending("sent");
    const optimistic = appendPendingThreadMessages([], [], [queued])[0]!;
    const delivered = { ...optimistic, pendingMessage: undefined };
    expect(appendPendingThreadMessages([delivered], [delivered], [queued])).toEqual([delivered]);
    expect(appendPendingThreadMessages([], [delivered], [queued])).toEqual([]);
  });

  it("stops showing an acknowledged message once the thread catches up, even when the feed hides it", () => {
    // A rolled-back or cancelled queued run keeps its message in projection.messages
    // while its user_message item leaves the visible feed.
    const echoed = pending("rolled-back");
    // A bounded projection pages an applied message out; it must not come back as pending.
    const pagedOut = { ...pending("paged-out"), sequence: 40 };
    const waiting = { ...pending("waiting"), sequence: 50 };
    const shown = selectPendingAcknowledgedMessages([echoed, pagedOut, waiting], {
      threadKey: "env:thread",
      queuedMessages: [],
      sequence: 45,
      projectedMessages: [{ id: echoed.messageId }],
    });
    expect(shown).toEqual([waiting]);
    expect(appendPendingThreadMessages([], [], shown).map((entry) => entry.id)).toEqual([
      "waiting",
    ]);
  });

  it("holds the starting rows between the server's copy of a message and its run", () => {
    const withTurn = createPendingTurnAppender();
    const runId = RunId.make("run");
    const zen = false;
    const rows = (feed: ReturnType<typeof withTurn>) => feed.map((entry) => entry.type);

    const sent = appendPendingThreadMessages([], [], [pending("sent")]);
    const waiting = withTurn(sent, { zen, startedRunId: null });
    expect(rows(waiting)).toEqual(["message", "pending-fold", "thinking"]);

    const row = sent[0]!;
    if (row.type !== "message") throw new Error("expected a message row");
    const { pendingMessage: _, ...copy } = row;
    const delivered = [{ ...copy, message: { ...copy.message, runId } }];
    const bridged = withTurn(delivered, { zen, startedRunId: null });
    expect(rows(bridged)).toEqual(["message", "pending-fold", "thinking"]);
    expect(bridged[1]).toBe(waiting[1]);

    expect(withTurn(delivered, { zen, startedRunId: runId })).toBe(delivered);
    // A thread opened on a message nobody watched being sent gets no rows.
    expect(createPendingTurnAppender()(delivered, { zen, startedRunId: null })).toBe(delivered);
  });
});
