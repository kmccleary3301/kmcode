import { PreviewAutomationControlReason } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const SensitiveLockReason = Schema.Literals(["privateTakeover", "secretTaint"]);
export type SensitiveLockReason = typeof SensitiveLockReason.Type;

export interface SensitiveLockSnapshot {
  readonly active: boolean;
  readonly reasons: ReadonlyArray<SensitiveLockReason>;
  readonly primaryReason: SensitiveLockReason | null;
  /** Monotonic main-frame document epoch; kept strictly separate from control generation. */
  readonly documentEpoch: number;
  readonly taintedFields: ReadonlyArray<string>;
}

export class BrowserSensitiveLockError extends Schema.TaggedError<BrowserSensitiveLockError>()(
  "BrowserSensitiveLockError",
  {
    operation: Schema.optional(Schema.String),
    reason: SensitiveLockReason,
    message: Schema.String,
  },
) {}

export const isBrowserSensitiveLockError = Schema.is(BrowserSensitiveLockError);

const sensitiveLockMessage = (reason: SensitiveLockReason, operation?: string): string => {
  const target = operation === undefined ? "Browser egress" : `Browser ${operation}`;
  if (reason === "privateTakeover") {
    return `${target} is blocked while a private sensitive takeover is active on this tab. Wait until the human exits the sensitive interval.`;
  }
  return `${target} is blocked while a sensitive interval or secret taint is active on this tab. Navigate to a new document or explicitly clear the sensitive lock first.`;
};

export class BrowserControlInterrupted extends Schema.TaggedError<BrowserControlInterrupted>()(
  "BrowserControlInterrupted",
  {
    message: Schema.String.pipe(
      Schema.withConstructorDefault(
        Effect.succeed("Browser control changed. Refresh the snapshot before trying again."),
      ),
    ),
    reason: PreviewAutomationControlReason.pipe(
      Schema.withConstructorDefault(Effect.succeed("interrupted" as const)),
    ),
  },
) {}

const settle = (work: Promise<unknown>) =>
  work.then(
    () => undefined,
    () => undefined,
  );

/** Reserves control immediately, but drains running work before the new owner can act. */
export class SessionControl {
  readonly agentId: string | null;
  private readonly onGenerationChange: () => void;
  private readonly onSensitiveLockChange: (state: SensitiveLockSnapshot) => void;
  private tail: Promise<unknown> = Promise.resolve();
  private latestHuman: {
    entry: { viewerId: string; key: string; input: unknown; run: (input: never) => Promise<void> };
    result: Promise<void>;
  } | null = null;
  private pending: Promise<void> = Promise.resolve();
  private readonly handoff = new Set<Promise<void>>();
  private owner: string | null = null;
  private epoch = 0;
  private closed = false;
  private privateTakeover = false;
  private secretTainted = false;
  private documentEpoch = 0;
  private readonly taintedFields = new Set<string>();
  private sensitiveEntries = 0;
  private lastSensitiveReason: SensitiveLockReason | null = null;

  constructor(
    agentId: string | null,
    onGenerationChange: () => void = () => {},
    onSensitiveLockChange: (state: SensitiveLockSnapshot) => void = () => {},
  ) {
    this.agentId = agentId;
    this.onGenerationChange = onGenerationChange;
    this.onSensitiveLockChange = onSensitiveLockChange;
  }

  get controller() {
    return this.owner;
  }

  get generation() {
    return this.epoch;
  }

  get currentDocumentEpoch() {
    return this.documentEpoch;
  }

  get sensitiveLockEntries() {
    return this.sensitiveEntries;
  }

  private get primarySensitiveLockReason(): SensitiveLockReason | null {
    if (this.privateTakeover) return "privateTakeover";
    if (this.secretTainted) return "secretTaint";
    return null;
  }

  get isSensitiveLocked() {
    return this.privateTakeover || this.secretTainted;
  }

  get sensitiveLock(): SensitiveLockSnapshot {
    const reasons: Array<SensitiveLockReason> = [];
    if (this.privateTakeover) reasons.push("privateTakeover");
    if (this.secretTainted) reasons.push("secretTaint");
    return {
      active: reasons.length > 0,
      reasons,
      primaryReason: this.primarySensitiveLockReason,
      documentEpoch: this.documentEpoch,
      taintedFields: [...this.taintedFields],
    };
  }

  private notifySensitiveLockChange() {
    this.onSensitiveLockChange(this.sensitiveLock);
  }

  enterSensitiveInterval(reason: SensitiveLockReason, options?: { readonly field?: string }) {
    this.assertOpen();
    let changed = false;
    if (reason === "privateTakeover") {
      if (!this.privateTakeover) {
        this.privateTakeover = true;
        changed = true;
      }
    } else {
      if (!this.secretTainted) {
        this.secretTainted = true;
        changed = true;
      }
      if (options?.field !== undefined && !this.taintedFields.has(options.field)) {
        this.taintedFields.add(options.field);
        changed = true;
      }
    }
    this.sensitiveEntries++;
    this.lastSensitiveReason = reason;
    if (changed) this.notifySensitiveLockChange();
  }

  exitSensitiveInterval(reason?: SensitiveLockReason) {
    let changed = false;
    if (reason === undefined || reason === "privateTakeover") {
      if (this.privateTakeover) {
        this.privateTakeover = false;
        changed = true;
      }
    }
    if (reason === undefined || reason === "secretTaint") {
      if (this.secretTainted || this.taintedFields.size > 0) {
        this.secretTainted = false;
        this.taintedFields.clear();
        changed = true;
      }
    }
    if (changed) this.notifySensitiveLockChange();
  }

  markSecretTaint(field?: string) {
    this.enterSensitiveInterval("secretTaint", field === undefined ? undefined : { field });
  }

  clearSensitiveLock(reason?: SensitiveLockReason) {
    this.exitSensitiveInterval(reason);
  }

  /** Cross-document main-frame navigation lifts secret taint without dropping an active human private takeover. */
  onDocumentNavigated() {
    this.documentEpoch++;
    this.exitSensitiveInterval("secretTaint");
  }

  assertEgressAllowed(operation?: string) {
    this.assertOpen();
    const reason = this.primarySensitiveLockReason;
    if (reason === null) return;
    throw new BrowserSensitiveLockError({
      ...(operation === undefined ? {} : { operation }),
      reason,
      message: sensitiveLockMessage(reason, operation),
    });
  }

  assertEgressUninterrupted(entryBefore: number, operation?: string) {
    this.assertEgressAllowed(operation);
    if (this.sensitiveEntries === entryBefore) return;
    const reason = this.lastSensitiveReason ?? "privateTakeover";
    throw new BrowserSensitiveLockError({
      ...(operation === undefined ? {} : { operation }),
      reason,
      message: sensitiveLockMessage(reason, operation),
    });
  }

  private enqueue<A>(run: () => Promise<A>): Promise<A> {
    this.latestHuman = null;
    const result = this.tail.then(run);
    this.tail = result.then(
      () => this.pending,
      () => this.pending,
    );
    return result;
  }

  /** An action can respond before its navigation commits, while later actions still wait. */
  track(work: Promise<unknown>) {
    this.pending = Promise.all([this.pending, settle(work)]).then(() => undefined);
  }

  /** Viewer input stays responsive, but control handoffs still drain its navigations. */
  trackUntilHandoff(work: Promise<unknown>) {
    const settled = settle(work).finally(() => {
      this.handoff.delete(settled);
    });
    this.handoff.add(settled);
  }

  private assertOpen() {
    if (this.closed)
      throw new BrowserControlInterrupted({
        message: "This browser tab is closed.",
        reason: "closed",
      });
  }

  private changeOwner(owner: string | null) {
    this.latestHuman = null;
    this.owner = owner;
    this.epoch++;
    this.onGenerationChange();
  }

  private async action<A>(allowed: () => boolean, run: () => Promise<A>, deadlineMs?: number) {
    this.assertOpen();
    if (!allowed())
      throw new BrowserControlInterrupted({ message: "You do not control this browser tab." });
    const epoch = this.epoch;
    return this.enqueue(async () => {
      this.assertOpen();
      if (epoch !== this.epoch || !allowed()) throw new BrowserControlInterrupted();
      if (deadlineMs !== undefined && performance.now() >= deadlineMs) {
        throw new DOMException(
          "This browser request expired before it could start.",
          "TimeoutError",
        );
      }
      return run();
    });
  }

  agentMayAct(agentId: string) {
    return this.agentId === null || this.agentId === agentId;
  }

  agent<A>(agentId: string, run: () => Promise<A>, deadlineMs?: number) {
    if (!this.agentMayAct(agentId))
      return Promise.reject(
        new BrowserControlInterrupted({
          message: "This tab belongs to another agent.",
          reason: "agentMismatch",
        }),
      );
    if (this.owner !== null)
      return Promise.reject(
        new BrowserControlInterrupted({
          message: "A human controls this tab.",
          reason: "humanControl",
        }),
      );
    return this.action(() => this.agentMayAct(agentId) && this.owner === null, run, deadlineMs);
  }

  agentCanActNow(agentId: string) {
    return this.agentMayAct(agentId) && this.owner === null;
  }

  /** Read without control or queueing during ordinary takeover; blocked under private takeover or secret taint. */
  async observe<A>(run: () => Promise<A>, operation?: string): Promise<A> {
    this.assertEgressAllowed(operation);
    const entryBefore = this.sensitiveEntries;
    const result = await run();
    this.assertEgressUninterrupted(entryBefore, operation);
    return result;
  }

  system<A>(run: () => Promise<A>) {
    this.assertOpen();
    return this.enqueue(async () => {
      this.assertOpen();
      return run();
    });
  }

  human<A>(viewerId: string, run: () => Promise<A>) {
    return this.action(() => this.owner === viewerId, run);
  }

  /**
   * Merge into only adjacent waiting work with the same key; the running action and
   * intervening actions keep their order. Work sharing a key must share its input type.
   */
  humanLatest<A>(
    viewerId: string,
    key: string,
    input: A,
    run: (input: A) => Promise<void>,
    merge: (waiting: A, next: A) => A = (_waiting, next) => next,
  ): Promise<void> {
    if (this.closed || this.owner !== viewerId) return this.human(viewerId, () => run(input));
    const latest = this.latestHuman;
    if (latest?.entry.viewerId === viewerId && latest.entry.key === key) {
      latest.entry.input = merge(latest.entry.input as A, input);
      latest.entry.run = run;
      return latest.result;
    }
    const entry = { viewerId, key, input, run };
    const result = this.human(viewerId, async () => {
      if (this.latestHuman?.entry === entry) this.latestHuman = null;
      await entry.run(entry.input);
    });
    this.latestHuman = { entry, result };
    return result;
  }

  async take(viewerId: string, options?: { readonly sensitive?: boolean }) {
    this.assertOpen();
    if (this.owner !== null && this.owner !== viewerId) {
      throw new BrowserControlInterrupted({ message: "Another viewer controls this browser tab." });
    }
    if (this.owner !== viewerId) this.changeOwner(viewerId);
    if (options?.sensitive === true) {
      this.enterSensitiveInterval("privateTakeover");
    } else if (options?.sensitive === false) {
      this.exitSensitiveInterval("privateTakeover");
    }
    return this.human(viewerId, async () => {});
  }

  async release(viewerId: string, afterDrain: () => Promise<void> = async () => {}) {
    this.assertOpen();
    if (this.owner !== viewerId) {
      throw new BrowserControlInterrupted({
        message: "Only the controlling viewer can release this browser tab.",
      });
    }
    this.changeOwner(null);
    await this.enqueue(async () => {
      try {
        await Promise.all(this.handoff);
        await afterDrain();
      } finally {
        if (this.owner === null || this.owner === viewerId) {
          this.exitSensitiveInterval("privateTakeover");
        }
      }
    });
  }

  async disconnect(viewerId: string, afterDrain?: () => Promise<void>) {
    if (!this.closed && this.owner === viewerId) await this.release(viewerId, afterDrain);
  }

  async close() {
    if (!this.closed) {
      this.closed = true;
      this.privateTakeover = false;
      this.secretTainted = false;
      this.taintedFields.clear();
      this.changeOwner(null);
    }
    await this.tail;
  }
}
