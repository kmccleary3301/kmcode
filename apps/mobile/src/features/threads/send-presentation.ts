import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import {
  adjacentAssistantReply,
  isBriefReply,
  waitingRows,
  type AgentWait,
  type PendingFoldFeedEntry,
  type PendingThreadFeedEntry,
  type ThreadFeedRow,
} from "./pending-thread-feed";

/** The two halves of one provider update reach the feed up to 66 ms apart. */
const PACKET_WAIT_MS = 120;
/** The answer reached the feed up to 290 ms after the end of its run. */
const ANSWER_WAIT_MS = 3000;
/** A server that answers sooner gets no "Sending…", instead of a flash of it. */
const SENDING_AFTER_MS = 800;

export type SendKind = "send" | "queue" | "promote";
export type LaunchSend = (
  id: string,
  kind: SendKind,
  composer: number,
  animate: boolean,
) => Promise<boolean>;

/** Brings the end up under the page the reader leaves. False when the end is near enough to scroll to. */
export type LeaveForEnd = (composer: number) => Promise<boolean>;

type Prompt = Extract<ThreadFeedEntry, { type: "message" }>;
type Attempt = {
  id: string;
  started: number;
  phase: "flying" | "landed" | "open";
  instant: boolean;
  /** Its agent has it, or has shown so by working on it. */
  received: boolean;
  unconfirmed: boolean;
  late?: boolean;
  localPrompt?: Prompt;
  timer?: ReturnType<typeof setTimeout>;
  sending?: ReturnType<typeof setTimeout>;
  release?: ReturnType<typeof setTimeout>;
  packet?: ReturnType<typeof setTimeout>;
  packetDue?: boolean;
  ending?: ReturnType<typeof setTimeout>;
  ended?: boolean;
  opened?: number;
};

export function agentAccepted(message: Prompt["message"]) {
  return confirmedInput(message.id, message.projectedItem?.item);
}

export function confirmedInput(
  id: string,
  item?: { type: string; messageId?: string; status: string; agentAcceptedAt?: unknown },
) {
  return (
    item?.type === "user_message" &&
    item.messageId === id &&
    item.status === "completed" &&
    item.agentAcceptedAt != null
  );
}

// One owner per mounted thread. The outbox, the projection and stop controls never wait on it.
export class SendPresentation {
  /** Sent messages whose to-do list has already opened. */
  readonly todos = new Set<string>();
  private listeners = new Set<() => void>();
  private attempts = new Map<string, Attempt>();
  private joining = new Set<string>();
  private retained: string[] = [];
  private view = this.makeSnapshot();

  retain(keys: string[]) {
    this.retained = keys;
  }

  private makeSnapshot() {
    return {
      joining: new Set(this.joining),
      retained: this.retained,
      present: this.present.bind(this),
      ids: new Set(this.attempts.keys()),
      flying: [...this.attempts.values()].some((attempt) => attempt.phase === "flying"),
    };
  }
  private prior: readonly ThreadFeedRow[] = [];
  private mounted = new Set<string>();

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  snapshot = () => this.view;
  joinQueue(id: string, flight: Promise<boolean> | undefined) {
    if (!flight) return;
    this.joining.add(id);
    this.changed();
    const landed = () => {
      if (this.joining.delete(id)) this.changed();
    };
    void flight.then(landed, landed);
  }

  private changed() {
    this.view = this.makeSnapshot();
    if (!this.view.flying) this.retained = [];
    for (const notify of this.listeners) notify();
  }

  begin(id: string, flight: Promise<boolean> | undefined, promoted?: Prompt) {
    if (this.attempts.has(id)) return false;
    const attempt: Attempt = {
      id,
      started: Date.now(),
      phase: flight ? "flying" : "open",
      instant: !flight,
      received: false,
      unconfirmed: false,
      localPrompt: promoted,
    };
    this.attempts.set(id, attempt);
    if (this.attempts.size > 32) this.remove(this.attempts.keys().next().value!);
    attempt.timer = setTimeout(() => {
      attempt.unconfirmed = true;
      this.changed();
    }, 8000);
    attempt.sending = setTimeout(() => {
      attempt.late = true;
      this.changed();
    }, SENDING_AFTER_MS);
    const land = (animated: boolean) => {
      if (this.attempts.get(id) !== attempt || attempt.phase !== "flying") return;
      attempt.instant = !animated;
      attempt.phase = animated ? "landed" : "open";
      if (animated) {
        attempt.release = setTimeout(() => {
          attempt.phase = "open";
          attempt.opened = performance.now();
          this.changed();
        }, 30);
      }
      this.changed();
    };
    void flight?.then(land, () => land(false));
    this.changed();
    return true;
  }

  get(id: string) {
    return this.attempts.get(id);
  }

  /** Whether a message of the reader's own is still on its way to its agent. */
  waits(message: Prompt["message"], undelivered: boolean) {
    const attempt = this.get(message.id);
    const status = message.projectedItem?.item.status;
    if (status === "cancelled" || status === "failed") return false;
    // It lands first, so the reader sees the color come.
    if (attempt?.phase === "flying") return true;
    if (attempt?.received || agentAccepted(message)) return false;
    return undelivered || status === "pending" || attempt !== undefined;
  }

  remove(id: string) {
    const attempt = this.get(id);
    if (!attempt) return;
    clearTimeout(attempt.timer);
    clearTimeout(attempt.sending);
    clearTimeout(attempt.release);
    clearTimeout(attempt.packet);
    clearTimeout(attempt.ending);
    this.attempts.delete(id);
    this.changed();
  }

  leave() {
    if (this.joining.size) {
      this.joining.clear();
      this.changed();
    }
    for (const id of this.attempts.keys()) this.remove(id);
    // The rows on screen stay. A return that changes none of them commits nothing, and the
    // next send would hold back the whole conversation.
    this.mounted.clear();
  }

  committed(rows: readonly ThreadFeedRow[]) {
    this.prior = rows;
    if (!this.attempts.size) return;
    let received = false;
    let answered = false;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]!;
      if (row.type !== "message" || row.message.role !== "user") {
        // Not every agent says that it has a message. Work after it says the same, unless it
        // was sent into a turn that goes on without it.
        answered ||=
          row.type !== "thinking" &&
          row.type !== "pending-fold" &&
          !(row.type === "run-fold" && row.workingSince);
        continue;
      }
      const attempt = this.get(row.id);
      const unread = row.message.projectedItem?.item.status === "pending";
      if (attempt && !attempt.received && ((answered && !unread) || agentAccepted(row.message))) {
        attempt.received = received = true;
        clearTimeout(attempt.timer);
        clearTimeout(attempt.sending);
      }
      answered = false;
      if (!attempt) continue;
      // The thread outline can acknowledge the first message before the
      // visible turn items contain it. Only the mounted feed hands it off.
      if (row.message.projectedItem) attempt.localPrompt = undefined;
      else if (row.pendingMessage?.creation) attempt.localPrompt = row;
    }
    if (received) this.changed();
  }

  // Hold only the displayed suffix. A second local prompt still owns its own slot.
  present(
    rows: readonly ThreadFeedRow[],
    working: string,
    sending: string,
    unconfirmed: string,
    runningId: string | null = null,
    settledId: string | null = null,
    agent: AgentWait | null = null,
  ): readonly ThreadFeedRow[] {
    if (!this.attempts.size) return rows;
    const local: Prompt[] = [];
    for (const { localPrompt } of this.attempts.values()) {
      if (localPrompt && !rows.some((row) => row.id === localPrompt.id)) local.push(localPrompt);
    }
    const result = local.length ? [...rows, ...local] : rows;
    const held = [...this.attempts.values()].find((item) => item.phase !== "open");
    if (held) {
      const before = this.prior.findIndex((row) => row.id === held.id);
      const prefix = before < 0 ? this.prior : this.prior.slice(0, before);
      const index = result.findIndex((row) => row.id === held.id);
      if (index < 0) return prefix;
      const prompts = result
        .slice(index)
        .filter((row) => row.type === "message" && row.message.role === "user");
      const last = prompts.at(-1);
      if (!last) return prefix;
      return [
        ...prefix,
        ...prompts,
        {
          type: "pending-fold",
          id: "reserve:" + last.id,
          messageId: last.id,
          createdAt: last.createdAt,
          reserve: true,
        },
      ];
    }
    const index = result.findLastIndex(
      (row) => row.type === "message" && row.message.role === "user",
    );
    const prompt = result[index];
    if (prompt?.type !== "message") return result;
    const attempt = this.get(prompt.id);
    if (!attempt) return result;
    const status = prompt.message.projectedItem?.item.status;
    if (status === "cancelled" || status === "failed") return result;
    const suffix = result.slice(index + 1);
    // One line stands for all of the wait, from the send until the agent has started.
    const line = (shown: boolean, says: AgentWait) => {
      const wait: PendingFoldFeedEntry = {
        type: "pending-fold",
        id: "delivery:" + prompt.id,
        messageId: prompt.id,
        createdAt: prompt.createdAt,
        ...(shown ? { ...says, since: attempt.started } : { reserve: true }),
      };
      return [...result.slice(0, index + 1), wait];
    };
    const start = suffix[0];
    if (start?.type === "pending-fold" && start.label !== undefined)
      return line(attempt.late === true || attempt.received, {
        label: start.label,
        driver: start.driver,
        starting: start.starting,
      });
    // A reply delivered whole can be the first half of a single provider
    // update. While the run still shows its opening wait, let the next item
    // or the end of the turn replace that wait. Never interrupt a live stream,
    // and never keep an answer the agent goes on working after.
    if (runningId !== null && !attempt.packetDue) {
      const packet = suffix.find((row) => row.type === "message");
      if (
        packet?.message.role === "assistant" &&
        packet.message.runId === runningId &&
        !packet.message.streaming &&
        !isBriefReply(packet) &&
        suffix.some((row) => row.type === "run-fold" && row.workingSince) &&
        suffix.every(
          (row) => row === packet || row.type === "run-fold" || row.type === "thinking",
        ) &&
        !this.prior.some((row) => row.id === packet.id)
      ) {
        attempt.packet ??= setTimeout(() => {
          attempt.packetDue = true;
          this.changed();
        }, PACKET_WAIT_MS);
        return result.filter((row) => row !== packet);
      }
    }
    if (
      suffix.some(
        (row) =>
          row.type !== "thinking" &&
          row.type !== "pending-fold" &&
          !(row.type === "run-fold" && row.workingSince),
      )
    )
      return result;
    const running =
      (runningId !== null && prompt.message.runId === runningId) ||
      suffix.some(
        (row) => row.type === "run-fold" && row.workingSince && row.runId === prompt.message.runId,
      );
    const settled = settledId !== null && prompt.message.runId === settledId;
    if (settled && !attempt.ended) {
      attempt.ending ??= setTimeout(() => {
        attempt.ended = true;
        this.changed();
      }, ANSWER_WAIT_MS);
    }
    if (settled && attempt.ended) return result;
    if (agentAccepted(prompt.message) || running || settled) {
      if (
        suffix.some(
          (row) => row.type === "run-fold" || (row.type === "thinking" && row.runId !== null),
        )
      )
        return result;
      // The run can finish one update before its answer. Replacing the mounted
      // clock with a fresh, initially hidden wait would leave its space blank.
      const priorWait = settled ? waitingRows(this.prior) : null;
      if (
        priorWait?.[0]?.type === "run-fold" &&
        priorWait[0].runId === settledId &&
        !priorWait[0].agents &&
        this.prior.at(-priorWait.length - 1)?.id === prompt.id
      )
        return [...result.slice(0, index + 1), ...priorWait];
      return [
        ...result.slice(0, index + 1),
        {
          type: "thinking",
          id: "working:" + prompt.id,
          runId: prompt.message.runId,
          createdAt: prompt.createdAt,
          label: working,
        },
      ];
    }
    // Once the server has it, what is left to wait for is the agent.
    const saved =
      prompt.message.projectedItem !== undefined ||
      ("acknowledged" in prompt && prompt.acknowledged === true);
    return line(
      attempt.late === true,
      saved && agent
        ? agent
        : { label: attempt.unconfirmed ? unconfirmed : sending, driver: undefined },
    );
  }

  // Capture the burst once, before virtualized cells mount. Never pace a buffered answer again.
  entrance(rows: readonly ThreadFeedRow[], index: number) {
    const row = rows[index];
    if (
      !this.attempts.size ||
      !row ||
      this.mounted.has(row.id) ||
      (row.type === "message" && row.message.role === "user")
    )
      return null;
    for (let i = index - 1; i >= 0; --i) {
      const previous = rows[i]!;
      if (previous.type !== "message" || previous.message.role !== "user") continue;
      const attempt = this.get(previous.id);
      if (!attempt || attempt.phase !== "open") return null;
      if (isBriefReply(row) || adjacentAssistantReply(rows, index)) return -1;
      if (attempt.instant && Date.now() - attempt.started < 300) return -1;
      return attempt.opened !== undefined && performance.now() - attempt.opened < 240
        ? Math.min(2, index - i - 1)
        : null;
    }
    return null;
  }

  mount(id: string) {
    if (this.attempts.size > 0) this.mounted.add(id);
  }
}

export function promotedPrompt(
  message: Extract<PendingThreadFeedEntry, { type: "message" }>["message"],
): Prompt {
  return { type: "message", id: message.id, createdAt: message.createdAt, message };
}
