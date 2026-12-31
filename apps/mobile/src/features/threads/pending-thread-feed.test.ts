import { compactEditorInsets } from "./compactEditorInsets";
import { SendPresentation, confirmedInput, promotedPrompt } from "./send-presentation";
import {
  rememberDraftImage,
  rememberSubmissionImages,
  sentImageHandoff,
} from "../../lib/sentImageHandoff";
import { MarkdownReveals } from "../../native/markdownReveal";
import { describe, expect, it, vi, afterEach } from "vite-plus/test";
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
  joinProviderStart,
  type ThreadFeedRow,
  appendAcceptedThreadMessages,
  appendPendingThreadMessages,
  createPendingTurnAppender,
  createThreadFeedGrouping,
  TranscriptArrivals,
  waitingRows,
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

  it("shows adjacent assistant packets from a catch-up window immediately", () => {
    const runId = RunId.make("run");
    const messages = appendPendingThreadMessages([], [], [pending("a"), pending("b")]);
    const replies = group(
      messages.map((row) => {
        if (row.type !== "message") throw new Error("Missing message");
        return { ...row, message: { ...row.message, role: "assistant" as const, runId } };
      }),
      {},
    );
    const feed = new TranscriptArrivals(true);
    feed.commit(rows(1), true);
    expect(feed.index([replies[0]!], 0)).toBe(0);
    expect(feed.index(replies, 0)).toBeNull();
    expect(feed.index(replies, 1)).toBeNull();
    feed.commit(replies, true);
    expect(feed.index(replies, 1)).toBeNull();
  });

  it("hands the displayed delivery line to the next heading only under its own prompt", () => {
    const feed = new TranscriptArrivals(true);
    const [prompt] = appendPendingThreadMessages([], [], [pending("mine")]);
    if (!prompt) throw new Error("Missing prompt");
    const initial = group([prompt], {});
    const working = [...initial, ...rows(2)];
    feed.commit(initial, true);
    feed.showDelivery(prompt.id, "Still sending", "", 123);
    expect(feed.replacesDelivery(rows(1, 2), 1)).toBeNull();
    expect(feed.replacesDelivery(working, 1)?.label).toBe("Still sending");
    feed.commit(working, true);
    expect(feed.replacesDelivery(working, 1)?.since).toBe(123);
    feed.mounted("2");
    expect(feed.replacesDelivery(working, 1)).toBeNull();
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

describe("local send handoff", () => {
  const prompt = (id: string) => {
    const [row] = appendPendingThreadMessages([], [], [pending(id)]);
    if (row?.type !== "message") throw new Error("no prompt");
    return row;
  };
  const answer = (id: string) => {
    const row = prompt(id);
    return {
      ...row,
      message: { ...row.message, role: "assistant" as const, text: "ready ".repeat(1000) },
    };
  };
  const work = {
    type: "run-fold",
    runId: RunId.make("test"),
    expanded: false,
    createdAt: "",
    id: "fold",
    label: "Worked",
  } as const;
  const wait = { type: "thinking", id: "wait", runId: null, createdAt: "" } as const;

  afterEach(() => vi.useRealTimers());

  it("keeps the durable first row through an empty outline to timeline handoff", async () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const creation = {
      ...pending("first"),
      creation: {
        projectId: ProjectId.make("project"),
        workspaceMode: "local" as const,
        branch: "main",
        worktreePath: null,
      },
    };
    const local = appendAcceptedThreadMessages([], [], creation);
    const flight = Promise.withResolvers<boolean>();
    sends.begin(creation.messageId, flight.promise);
    sends.committed(sends.present(local, "a", "b", "c"));
    const during = () => sends.present([], "a", "b", "c");
    expect(during()[0]).toBe(local[0]);
    flight.resolve(true);
    await vi.advanceTimersByTimeAsync(30);
    expect(during()[0]).toBe(local[0]);
    expect(sends.present([prompt("first")], "a", "b", "c").map((row) => row.id)).toEqual([
      "first",
      "delivery:first",
    ]);
    sends.leave();
    expect(during()).toEqual([]);
  });

  it("keeps the conversation when a send follows a return that changed nothing", async () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const page = [prompt("earlier"), answer("reply")];
    sends.committed(page);
    sends.leave();
    const flight = Promise.withResolvers<boolean>();
    sends.begin("send", flight.promise);
    expect(sends.present(page, "a", "b", "c")).toEqual(page);
    expect(
      sends
        .present([...page, prompt("send"), answer("next")], "a", "b", "c")
        .map((row) => row.id)
        .slice(0, 3),
    ).toEqual(["earlier", "reply", "send"]);
    sends.leave();
  });

  it("holds a long first packet for its other half but shows brief replies and streams immediately", async () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const first = answer("first");
    const packet = { ...first, message: { ...first.message, runId: work.runId, streaming: false } };
    const opening = [prompt("send"), { ...work, workingSince: "2026-12-25T01:00:00Z" }];
    const single = [...opening, packet, wait];
    const stream = { ...packet, message: { ...packet.message, streaming: true } };
    const pair = [...opening, packet, { ...packet, id: "second" }];
    sends.begin("send", undefined);
    const brief = [...opening, { ...packet, message: { ...packet.message, text: "Done." } }, wait];
    expect(sends.present(brief, "a", "b", "c", work.runId)).toBe(brief);
    expect(sends.present(single, "a", "b", "c", work.runId)).toEqual([...opening, wait]);
    expect(sends.present(pair, "a", "b", "c", work.runId)).toBe(pair);
    await vi.advanceTimersByTimeAsync(120);
    expect(sends.present(single, "a", "b", "c", work.runId)).toBe(single);
    sends.remove("send");
    sends.begin("send", undefined);
    expect(sends.present(single, "a", "b", "c")).toBe(single);
    const active = [...opening, stream];
    expect(sends.present(active, "a", "b", "c", work.runId)).toBe(active);
    sends.committed(active);
    expect(sends.present(single, "a", "b", "c", work.runId)).toBe(single);
    sends.leave();
  });

  it("holds the complete burst until actual landing plus 30 ms, then reveals the latest whole answer once", async () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const flight = Promise.withResolvers<boolean>();
    const message = prompt("send");
    const earlier = answer("previous");
    const packet = (id: string) => {
      const row = answer(id);
      return { ...row, message: { ...row.message, runId: work.runId } };
    };
    const reply = packet("response");
    sends.committed([earlier]);
    sends.begin(message.id, flight.promise);
    const rows = [earlier, message, work, packet("thought"), reply, wait];
    const visible = () => sends.present(rows, "waiting", "sending", "uncertain");
    await vi.advanceTimersByTimeAsync(650);
    expect(visible().map((row) => row.id)).toEqual(["previous", "send", "reserve:send"]);
    flight.resolve(true);
    await vi.advanceTimersByTimeAsync(29);
    expect(visible().at(-1)).toMatchObject({ reserve: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(visible()).toBe(rows);
    expect(visible()[4]).toBe(reply);
    expect([2, 3, 4, 5].map((i) => sends.entrance(rows, i))).toEqual([0, -1, -1, 2]);
    expect(sends.entrance([earlier, message, work, reply, wait], 3)).toBe(1);
    sends.mount(reply.id);
    expect(sends.entrance(rows, 4)).toBeNull();
    sends.leave();
  });

  it("counts the rows under a prompt only until its answer, first step or settled fold", () => {
    const sent = { ...prompt("send"), pendingMessage: undefined };
    const header = { ...work, workingSince: "2026-12-25T01:00:00Z" };
    expect(waitingRows([answer("previous"), prompt("send")])).toEqual([]);
    expect(waitingRows([sent, header, wait])).toEqual([header, wait]);
    for (const rows of [
      [],
      [sent],
      [sent, work],
      [sent, header, answer("reply")],
      [sent, header, answer("reply"), wait],
    ]) {
      expect(waitingRows(rows)).toBeNull();
    }
  });

  it("keeps the wait when a run ends before its answer arrives, for three seconds at most", async () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const row = prompt("send");
    const sent = {
      ...row,
      pendingMessage: undefined,
      message: { ...row.message, runId: work.runId },
    };
    sends.begin("send", undefined);
    const visible = (rows: Parameters<SendPresentation["present"]>[0]) =>
      sends.present(rows, "working", "sending", "uncertain", null, work.runId);
    expect(visible([sent]).at(-1)).toMatchObject({ type: "thinking", label: "working" });
    const heading = { ...work, workingSince: "2026-12-25T01:00:00Z" };
    const working = [sent, heading, wait];
    sends.committed(working);
    expect(visible([sent])).toEqual(working);
    const answered = [sent, answer("reply")];
    expect(visible(answered)).toBe(answered);
    await vi.advanceTimersByTimeAsync(2999);
    expect(visible([sent])).toEqual(working);
    await vi.advanceTimersByTimeAsync(1);
    expect(visible([sent])).toEqual([sent]);
    sends.leave();
  });

  it("names a slow send only, changes at eight seconds and never treats an echo as a receipt", async () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    sends.begin("local", undefined);
    const visible = () => sends.present([prompt("local"), wait], "waiting", "sending", "uncertain");
    expect(visible()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(799);
    expect(visible().at(-1)).toMatchObject({ reserve: true });
    expect(visible().at(-1)).not.toHaveProperty("label");
    await vi.advanceTimersByTimeAsync(1);
    expect(visible().at(-1)).toMatchObject({ label: "sending" });
    await vi.advanceTimersByTimeAsync(7199);
    expect(visible().at(-1)).toMatchObject({ label: "sending" });
    await vi.advanceTimersByTimeAsync(1);
    expect(visible().at(-1)).toMatchObject({ label: "uncertain" });
    const item = { messageId: "local", type: "user_message", status: "completed" };
    expect(confirmedInput("local", item)).toBe(false);
    const proof = { ...item, agentAcceptedAt: 1 };
    expect(confirmedInput("other", proof)).toBe(false);
    expect(confirmedInput("local", { ...proof, status: "failed" })).toBe(false);
    expect(confirmedInput("local", proof)).toBe(true);
    sends.leave();
  });

  it("names the agent once the server has the message, and keeps one line while it starts", () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const agent = { label: "waiting for it", driver: "omp" };
    const show = (rows: readonly ThreadFeedRow[], unstarted: typeof agent | null = null) =>
      sends.present(
        joinProviderStart(rows, unstarted),
        "work",
        "sending",
        "still",
        null,
        null,
        agent,
      );
    const sent = prompt("local");
    const saved = { ...sent, acknowledged: true };
    const clock = { ...work, workingSince: sent.createdAt };
    const starting = {
      ...wait,
      providerStartingLabel: "Starting it",
      providerStartingDriver: "omp",
    };
    // A reader who opens the thread at this point sees the step at once.
    expect(show([sent, clock, starting]).slice(1)).toMatchObject([{ label: "Starting it" }]);
    sends.begin("local", undefined);
    expect(show([sent, clock, starting]).slice(1)).toMatchObject([{ reserve: true }]);
    vi.advanceTimersByTime(800);
    expect(show([sent]).at(-1)).toMatchObject({ label: "sending", driver: undefined });
    expect(show([saved]).at(-1)).toMatchObject({ label: "waiting for it", driver: "omp" });
    const line = show([saved, clock, starting]);
    expect(line.slice(1)).toMatchObject([
      { id: "delivery:local", label: "Starting it", driver: "omp", starting: true },
    ]);
    expect(show([saved, clock, wait], agent).slice(1)).toMatchObject([
      { id: "delivery:local", label: "waiting for it" },
    ]);
    // Only a run that has started has a clock.
    const working = [saved, clock, wait];
    expect(joinProviderStart(working, null)).toBe(working);
    const steered = [sent, clock, answer("reply"), starting];
    expect(joinProviderStart(steered, agent)).toBe(steered);
    sends.leave();
  });

  it("stops reporting delivery only for the matching running turn, even without a receipt", () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const row = prompt("local");
    const runId = RunId.make("active");
    const current = { ...row, message: { ...row.message, runId } };
    sends.begin("local", undefined);
    vi.advanceTimersByTime(8000);
    expect(
      sends.present([current], "work", "sending", "uncertain", "previous").at(-1),
    ).toMatchObject({ label: "uncertain" });
    expect(sends.present([current], "work", "sending", "uncertain", runId).at(-1)).toMatchObject({
      type: "thinking",
      label: "work",
    });
    const working = [current, { ...work, runId, workingSince: current.createdAt }];
    expect(sends.present(working, "work", "sending", "uncertain", runId)).toBe(working);
    sends.leave();
  });

  it("places the RTL hint after the attachment control even if the locale changes while open", () => {
    const measured = compactEditorInsets({
      slotX: 44,
      slotWidth: 220,
      rowWidth: 366,
      isRTL: false,
    });
    const mirrored = compactEditorInsets({
      slotX: 102,
      slotWidth: 220,
      rowWidth: 366,
      isRTL: true,
    });
    expect(measured).toEqual({ left: 48, right: 106 });
    expect(measured).toEqual(mirrored);
  });

  it("mutes a message until its agent has it, or works on it", () => {
    const sends = new SendPresentation();
    const sent = prompt("local");
    const item = { type: "user_message", messageId: "local", status: "completed" };
    const seen = (extra: object) =>
      ({ ...sent.message, projectedItem: { item: { ...item, ...extra } } }) as typeof sent.message;
    expect(sends.waits(sent.message, false)).toBe(false);
    expect(sends.waits(sent.message, true)).toBe(true);
    sends.begin("local", undefined);
    expect(sends.waits(sent.message, false)).toBe(true);
    expect(sends.waits(seen({}), false)).toBe(true);
    expect(sends.waits(seen({ agentAcceptedAt: 1 }), false)).toBe(false);
    expect(sends.waits(seen({ status: "failed" }), false)).toBe(false);
    // Work in the turn it was sent into says nothing about a steer nobody read yet.
    const steer = { ...sent, message: seen({ status: "pending" }) };
    sends.committed([steer, answer("work")]);
    expect(sends.waits(steer.message, false)).toBe(true);
    const read = { ...sent, message: seen({}) };
    sends.committed([read, answer("work")]);
    expect(sends.waits(read.message, false)).toBe(false);
    sends.leave();
  });

  it("reserves joining cards through landing and excludes only the promoted ID until rejection", async () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const joining = Promise.withResolvers<boolean>();
    sends.joinQueue("second", joining.promise);
    expect([...sends.snapshot().joining]).toEqual(["second"]);
    joining.resolve(true);
    await joining.promise;
    expect(sends.snapshot().joining.size).toBe(0);
    sends.begin(
      "card",
      Promise.withResolvers<boolean>().promise,
      promotedPrompt(prompt("card").message),
    );
    expect(["card", "second"].filter((id) => !sends.snapshot().ids.has(id))).toEqual(["second"]);
    sends.remove("card");
    expect(sends.snapshot().ids.has("card")).toBe(false);
  });

  it("keeps a steer after earlier work, rejects duplicate promotion, and restores the queue after rejection", () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const promoted = promotedPrompt(prompt("queued").message);
    expect(sends.begin("queued", undefined, promoted)).toBe(true);
    expect(sends.begin("queued", undefined, promoted)).toBe(false);
    expect(sends.present([work], "a", "b", "c").map((row) => row.id)).toEqual([
      "fold",
      "queued",
      "delivery:queued",
    ]);
    expect(
      sends.present([work, promoted, answer("result")], "a", "b", "c").map((row) => row.id),
    ).toEqual(["fold", "queued", "result"]);
    sends.remove("queued");
    expect(sends.present([work], "a", "b", "c")).toEqual([work]);
  });

  it("gives both inputs independent landing and receipt gates, and abandons remaining animation on leave", async () => {
    vi.useFakeTimers();
    const sends = new SendPresentation();
    const a = Promise.withResolvers<boolean>();
    const b = Promise.withResolvers<boolean>();
    sends.begin("one", a.promise);
    await vi.advanceTimersByTimeAsync(110);
    sends.begin("two", b.promise);
    const rows = [prompt("one"), answer("old"), prompt("two"), answer("new")];
    expect(sends.present(rows, "a", "b", "c").map((row) => row.id)).toEqual([
      "one",
      "two",
      "reserve:two",
    ]);
    const accepted = (id: string) =>
      ({
        ...prompt(id).message,
        projectedItem: {
          item: { type: "user_message", messageId: id, status: "completed", agentAcceptedAt: 1 },
        },
      }) as unknown as Parameters<typeof sends.waits>[0];
    expect(sends.waits(accepted("one"), false)).toBe(true);
    a.resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(sends.waits(accepted("one"), false)).toBe(false);
    expect(sends.waits(accepted("two"), false)).toBe(true);
    expect(sends.snapshot().flying).toBe(true);
    sends.leave();
    expect(sends.snapshot().flying).toBe(false);
    b.resolve(true);
    await vi.advanceTimersByTimeAsync(290);
    expect(sends.waits(accepted("two"), false)).toBe(false);
    expect(sends.present(rows, "a", "b", "c")).toBe(rows);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cuts to the real row on touch, reduced motion or a key", async () => {
    vi.useFakeTimers();
    for (const flight of [undefined, Promise.resolve(false)]) {
      const sends = new SendPresentation();
      sends.begin("one", flight);
      await vi.advanceTimersByTimeAsync(0);
      const rows = [prompt("one"), answer("ready")];
      expect(sends.present(rows, "a", "b", "c")).toBe(rows);
      expect(sends.entrance(rows, 1)).toBe(-1);
      sends.leave();
    }
  });

  it("carries four selected sizes through an upload that replaces all ids before the pending bubble mounts", () => {
    const items = ["a", "b", "a", "c"].map((id) => ({ id, mimeType: "image/png" }));
    for (const id of ["a", "b", "c"])
      rememberDraftImage(id, { uri: id, aspectRatio: 2, size: { width: 200, height: 100 } });
    rememberSubmissionImages("upload", items);
    expect(items.map((_, index) => sentImageHandoff("upload", index)?.uri)).toEqual([
      "a",
      "b",
      "a",
      "c",
    ]);
    expect(sentImageHandoff("upload", 2)?.size).toEqual({ width: 200, height: 100 });
    expect(sentImageHandoff("another", 0)).toBeUndefined();
  });
});
