/**
 * Stage 3 event-driven post-action OutcomeSettler.
 * Replaces fixed sleeps with immediate predicate checks, mutation quiet windows,
 * deadline caps, and AbortSignal cancellation.
 */

export type SettleReason = "aborted" | "deadline" | "predicate" | "quiet";

export interface OutcomeSettlerClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface OutcomeSettleOptions {
  readonly subscribe?: ((onMutation: () => void) => () => void) | undefined;
  readonly checkPredicate?: (() => boolean | Promise<boolean>) | undefined;
  readonly quietWindowMs?: number | undefined;
  readonly deadlineMs?: number | undefined;
  readonly dispatchMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly clock?: OutcomeSettlerClock | undefined;
}

export interface OutcomeSettleResult {
  readonly settledBy: SettleReason;
  readonly dispatchMs: number;
  readonly firstChangeMs: number | null;
  readonly settleMs: number;
  readonly totalMs: number;
  readonly mutationCount: number;
}

const DEFAULT_OUTCOME_SETTLER_CLOCK: OutcomeSettlerClock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- cua-core has no Effect runtime; tests inject a deterministic clock.
    return globalThis.setTimeout(callback, ms);
  },
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

export async function settleAfterAction(
  options: OutcomeSettleOptions = {},
): Promise<OutcomeSettleResult> {
  const clock = options.clock ?? DEFAULT_OUTCOME_SETTLER_CLOCK;
  const quietWindowMs = Math.max(0, options.quietWindowMs ?? 50);
  const deadlineMs = Math.max(0, options.deadlineMs ?? 1200);
  const dispatchMs = Math.max(0, options.dispatchMs ?? 0);
  const startMs = clock.now();

  const buildResult = (
    settledBy: SettleReason,
    firstChangeMs: number | null,
    mutationCount: number,
  ): OutcomeSettleResult => {
    const settleMs = Math.max(0, clock.now() - startMs);
    return {
      settledBy,
      dispatchMs,
      firstChangeMs,
      settleMs,
      totalMs: dispatchMs + settleMs,
      mutationCount,
    };
  };

  if (options.signal?.aborted) {
    return buildResult("aborted", null, 0);
  }

  if (options.checkPredicate !== undefined) {
    const initialMatch = await options.checkPredicate();
    if (options.signal?.aborted) {
      return buildResult("aborted", null, 0);
    }
    if (initialMatch) {
      return buildResult("predicate", 0, 0);
    }
  }

  if (deadlineMs === 0) {
    return buildResult("deadline", null, 0);
  }

  return new Promise<OutcomeSettleResult>((resolve) => {
    let settled = false;
    let firstChangeMs: number | null = null;
    let mutationCount = 0;
    let quietHandle: unknown;
    let deadlineHandle: unknown;
    let unsubscribe: (() => void) | undefined;

    const cleanup = () => {
      if (quietHandle !== undefined) {
        clock.clearTimeout(quietHandle);
        quietHandle = undefined;
      }
      if (deadlineHandle !== undefined) {
        clock.clearTimeout(deadlineHandle);
        deadlineHandle = undefined;
      }
      if (unsubscribe !== undefined) {
        const unsub = unsubscribe;
        unsubscribe = undefined;
        unsub();
      }
      options.signal?.removeEventListener("abort", onAbort);
    };

    const finish = (reason: SettleReason) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(buildResult(reason, firstChangeMs, mutationCount));
    };

    const evaluatePredicate = async (fallbackReason?: SettleReason) => {
      if (settled) return;
      if (options.checkPredicate !== undefined) {
        try {
          const matched = await options.checkPredicate();
          if (settled) return;
          if (options.signal?.aborted) {
            finish("aborted");
            return;
          }
          if (matched) {
            finish("predicate");
            return;
          }
        } catch {
          if (settled) return;
        }
      }
      if (fallbackReason !== undefined) {
        finish(fallbackReason);
      }
    };

    const onAbort = () => {
      finish("aborted");
    };

    const scheduleQuietTimer = () => {
      if (quietHandle !== undefined) {
        clock.clearTimeout(quietHandle);
        quietHandle = undefined;
      }
      const elapsed = Math.max(0, clock.now() - startMs);
      const remaining = Math.max(0, deadlineMs - elapsed);
      const delay = Math.min(quietWindowMs, remaining);
      quietHandle = clock.setTimeout(() => {
        quietHandle = undefined;
        void evaluatePredicate("quiet");
      }, delay);
    };

    const onMutation = () => {
      if (settled) return;
      mutationCount += 1;
      if (firstChangeMs === null) {
        firstChangeMs = Math.max(0, clock.now() - startMs);
      }
      scheduleQuietTimer();
      if (options.checkPredicate !== undefined) {
        void evaluatePredicate();
      }
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (options.subscribe !== undefined) {
      unsubscribe = options.subscribe(onMutation);
    }

    if (settled) {
      return;
    }

    deadlineHandle = clock.setTimeout(() => {
      deadlineHandle = undefined;
      void evaluatePredicate("deadline");
    }, deadlineMs);
  });
}
