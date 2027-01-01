import { describe, expect, it } from "vite-plus/test";

import {
  AxTreeDiffStore,
  CUA_TOPIC_DOCS,
  CuaBatchRunner,
  CuaEgressGate,
  CuaToolCatalog,
  OUTPUT_SHEDDING_PRIORITY,
  SessionInputArbiter,
  applyAnchoredDiff,
  computeAnchoredDiff,
  deliveredOutcome,
  extractStrippedRef,
  fenceUntrusted,
  formatActionReceipt,
  formatArbiterLaneKey,
  formatArbiterTargetKey,
  formatSelfTeachingError,
  getTopicDoc,
  listTopicDocs,
  refusedOutcome,
  renderAnchoredDiffText,
  renderFullTreeText,
  runCuaBatch,
  sanitizeSurrogates,
  settleAfterAction,
  shedOutputToBudget,
  unknownOutcome,
  utf8ByteLength,
  type AxNode,
  type AxTreeSnapshot,
  type CuaActionOutcome,
  type CuaBatchExecutor,
  type CuaBatchLiveState,
  type CuaBatchObservedElement,
  type CuaBatchStep,
  type OutcomeSettlerClock,
} from "./index.ts";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface VirtualTimer {
  readonly id: number;
  readonly fireAt: number;
  readonly callback: () => void;
  cancelled: boolean;
}

interface VirtualClock extends OutcomeSettlerClock {
  advanceBy(ms: number): void;
  pendingCount(): number;
}

function createVirtualClock(initialMs = 0): VirtualClock {
  let currentMs = initialMs;
  let nextId = 1;
  const timers: VirtualTimer[] = [];

  return {
    now: () => currentMs,
    setTimeout(callback, ms) {
      const timer: VirtualTimer = {
        id: nextId,
        fireAt: currentMs + Math.max(0, ms),
        callback,
        cancelled: false,
      };
      nextId += 1;
      timers.push(timer);
      return timer.id;
    },
    clearTimeout(handle) {
      const id = handle as number;
      for (const timer of timers) {
        if (timer.id === id) {
          timer.cancelled = true;
        }
      }
    },
    advanceBy(ms) {
      const targetMs = currentMs + Math.max(0, ms);
      while (true) {
        let earliestIdx = -1;
        let earliestTime = Number.POSITIVE_INFINITY;
        for (let i = 0; i < timers.length; i += 1) {
          const timer = timers[i]!;
          if (!timer.cancelled && timer.fireAt <= targetMs && timer.fireAt < earliestTime) {
            earliestTime = timer.fireAt;
            earliestIdx = i;
          }
        }
        if (earliestIdx === -1) {
          break;
        }
        const [timer] = timers.splice(earliestIdx, 1);
        if (timer !== undefined && !timer.cancelled) {
          currentMs = timer.fireAt;
          timer.callback();
        }
      }
      currentMs = targetMs;
    },
    pendingCount() {
      return timers.filter((t) => !t.cancelled).length;
    },
  };
}

function createMockBatchHarness() {
  const egressGate = new CuaEgressGate();
  let controlGeneration = 1;
  let observationRevision = 1;
  let rootId = "root-v1";
  let url = "https://app.example.test/checkout";
  const elements = new Map<string, CuaBatchObservedElement>([
    ["btn-start", { ref: "btn-start", role: "button", name: "Start", enabled: true }],
    ["input-email", { ref: "input-email", role: "textbox", name: "Email", enabled: true }],
    ["btn-submit", { ref: "btn-submit", role: "button", name: "\u200ESubmit", enabled: true }],
  ]);
  const executedSteps: Array<{ readonly stepIndex: number; readonly kind: CuaBatchStep["kind"] }> =
    [];
  let observeCalls = 0;
  let stepHook:
    | ((
        step: CuaBatchStep,
        stepIndex: number,
      ) => Promise<CuaActionOutcome | undefined> | CuaActionOutcome | undefined)
    | undefined;

  const executor: CuaBatchExecutor = {
    egressGate,
    getLiveState(): CuaBatchLiveState {
      return {
        surface: "browser",
        hostId: "local",
        targetId: "tab-1",
        controlGeneration,
        observationRevision,
        rootId,
        url,
        elements,
      };
    },
    async executeStep(step, ctx) {
      executedSteps.push({ stepIndex: ctx.stepIndex, kind: step.kind });
      if (stepHook !== undefined) {
        const custom = await stepHook(step, ctx.stepIndex);
        if (custom !== undefined) {
          return custom;
        }
      }
      observationRevision += 1;
      return deliveredOutcome({
        nativeStatus: `executed_${step.kind}`,
        data: { stepIndex: ctx.stepIndex, kind: step.kind },
      });
    },
    async observe() {
      observeCalls += 1;
      return deliveredOutcome({
        nativeStatus: "observed",
        data: { rootId, revision: observationRevision, url },
      });
    },
  };

  return {
    executor,
    egressGate,
    executedSteps,
    elements,
    getObserveCalls: () => observeCalls,
    bumpControlGeneration: () => {
      controlGeneration += 1;
      return controlGeneration;
    },
    setRootId: (nextRootId: string) => {
      rootId = nextRootId;
    },
    setUrl: (nextUrl: string) => {
      url = nextUrl;
    },
    setStepHook: (
      hook: (
        step: CuaBatchStep,
        stepIndex: number,
      ) => Promise<CuaActionOutcome | undefined> | CuaActionOutcome | undefined,
    ) => {
      stepHook = hook;
    },
  };
}

describe("Stage 2: CuaBatchRunner", () => {
  it("commits a 3-step happy path with per-step guards and optional finalObserve", async () => {
    const harness = createMockBatchHarness();
    const runner = new CuaBatchRunner(harness.executor);

    const result = await runner.run({
      expectedControlGeneration: 1,
      finalObserve: { includeAccessibilityTree: true },
      steps: [
        {
          stepId: "s0",
          kind: "click",
          ref: "btn-start",
          expect: {
            rootId: "root-v1",
            urlIncludes: "/checkout",
            element: { ref: "btn-start", role: "button", normalizedName: "Start", enabled: true },
          },
        },
        {
          stepId: "s1",
          kind: "type",
          ref: "input-email",
          text: "kyle@example.test",
          expect: {
            element: { ref: "input-email", role: "textbox", normalizedName: "Email" },
          },
        },
        {
          stepId: "s2",
          kind: "click",
          ref: "btn-submit",
          expect: {
            element: { ref: "btn-submit", role: "button", normalizedName: "Submit", enabled: true },
          },
        },
      ],
    });

    expect(result.outcome.status).toBe("delivered");
    expect(result.committedSteps).toBe(3);
    expect(result.totalSteps).toBe(3);
    expect(result.prohibitAutoRetry).toBe(false);
    expect(result.stepReceipts).toHaveLength(3);
    expect(result.finalObservationSuppressed).toBe(false);
    expect(result.finalObservation).toEqual({
      rootId: "root-v1",
      revision: 4,
      url: "https://app.example.test/checkout",
    });
    expect(harness.getObserveCalls()).toBe(1);
    expect(harness.executedSteps.map((s) => s.kind)).toEqual(["click", "type", "click"]);
  });

  it("refuses step 0 pre-dispatch when precondition guard fails with committedSteps=0", async () => {
    const harness = createMockBatchHarness();

    const result = await runCuaBatch(harness.executor, {
      expectedControlGeneration: 1,
      steps: [
        {
          kind: "click",
          ref: "btn-start",
          expect: {
            rootId: "root-stale",
          },
        },
        { kind: "press", key: "Enter" },
      ],
    });

    expect(result.outcome.status).toBe("refused");
    if (result.outcome.status === "refused") {
      expect(result.outcome.refusalCode).toBe("stale_root_id");
      expect(result.outcome.retryable).toBe(false);
    }
    expect(result.committedSteps).toBe(0);
    expect(result.failedStepIndex).toBe(0);
    expect(result.stepReceipts).toHaveLength(1);
    expect(result.stepReceipts[0]?.phase).toBe("pre_dispatch");
    expect(harness.executedSteps).toHaveLength(0);
  });

  it("returns partial with committedSteps=1 when step 1 fails stale element guard after step 0 shifts tree", async () => {
    const harness = createMockBatchHarness();
    harness.setStepHook((_step, idx) => {
      if (idx === 0) {
        // Simulate Calculator index shift: btn-submit ref now points to a different control.
        harness.elements.set("btn-submit", {
          ref: "btn-submit",
          role: "button",
          name: "\u200ECancel",
          enabled: true,
        });
      }
      return undefined;
    });

    const result = await runCuaBatch(harness.executor, {
      expectedControlGeneration: 1,
      steps: [
        { kind: "click", ref: "btn-start" },
        {
          kind: "click",
          ref: "btn-submit",
          expect: {
            element: { ref: "btn-submit", role: "button", normalizedName: "Submit", enabled: true },
          },
        },
        { kind: "press", key: "Enter" },
      ],
    });

    expect(result.outcome.status).toBe("partial");
    if (result.outcome.status === "partial") {
      expect(result.outcome.retryable).toBe(false);
      expect(result.outcome.data?.committedSteps).toBe(1);
      expect(result.outcome.data?.failedStepIndex).toBe(1);
    }
    expect(result.committedSteps).toBe(1);
    expect(result.failedStepIndex).toBe(1);
    expect(result.stepReceipts).toHaveLength(2);
    expect(result.stepReceipts[0]?.outcome.status).toBe("delivered");
    expect(result.stepReceipts[1]?.phase).toBe("pre_dispatch");
    expect(result.stepReceipts[1]?.outcome.status).toBe("refused");
    expect(harness.executedSteps).toEqual([{ stepIndex: 0, kind: "click" }]);
  });

  it("halts immediately with unknown and prohibitAutoRetry=true on mid-flight abort and never runs step 2", async () => {
    const harness = createMockBatchHarness();
    const controller = new AbortController();
    const step1Started = createDeferred<void>();
    const step1Release = createDeferred<void>();

    harness.setStepHook(async (_step, idx) => {
      if (idx === 1) {
        step1Started.resolve();
        await step1Release.promise;
        return deliveredOutcome({ nativeStatus: "late_finish" });
      }
      return undefined;
    });

    const batchPromise = runCuaBatch(harness.executor, {
      expectedControlGeneration: 1,
      signal: controller.signal,
      finalObserve: true,
      steps: [
        { kind: "click", ref: "btn-start" },
        { kind: "type", ref: "input-email", text: "user@example.test" },
        { kind: "click", ref: "btn-submit" },
      ],
    });

    await step1Started.promise;
    controller.abort("user_cancelled_run");
    const result = await batchPromise;
    step1Release.resolve();

    expect(result.outcome.status).toBe("unknown");
    if (result.outcome.status === "unknown") {
      expect(result.outcome.reason).toBe("aborted_in_flight");
      expect(result.outcome.prohibitAutoRetry).toBe(true);
    }
    expect(result.committedSteps).toBe(1);
    expect(result.ambiguousStepIndex).toBe(1);
    expect(result.prohibitAutoRetry).toBe(true);
    expect(harness.executedSteps).toEqual([
      { stepIndex: 0, kind: "click" },
      { stepIndex: 1, kind: "type" },
    ]);
    expect(harness.getObserveCalls()).toBe(0);
  });

  it("suppresses finalObserve cleanly when CuaEgressGate enters a sensitive interval", async () => {
    const harness = createMockBatchHarness();
    harness.setStepHook((step) => {
      if (step.kind === "fillSecretRef") {
        harness.egressGate.enterSensitive("card_entry");
      }
      return undefined;
    });

    const result = await runCuaBatch(harness.executor, {
      expectedControlGeneration: 1,
      finalObserve: { includeAccessibilityTree: true, includeScreenshot: true },
      steps: [
        { kind: "click", ref: "btn-start" },
        { kind: "fillSecretRef", ref: "input-email", secretRef: "secret-ref:deadbeef" },
      ],
    });

    expect(result.outcome.status).toBe("delivered");
    expect(result.committedSteps).toBe(2);
    expect(result.finalObservation).toBeUndefined();
    expect(result.finalObservationSuppressed).toBe(true);
    expect(result.finalObservationSuppressionOutcome?.refusalCode).toBe("egress_blocked_sensitive");
    expect(harness.getObserveCalls()).toBe(0);
  });

  it("refuses step 0 on pre-aborted signal and marks mid-flight takeover unknown without retrying", async () => {
    const harness = createMockBatchHarness();
    const preAborted = new AbortController();
    preAborted.abort("already_cancelled");

    const preResult = await runCuaBatch(harness.executor, {
      expectedControlGeneration: 1,
      signal: preAborted.signal,
      steps: [{ kind: "click", ref: "btn-start" }],
    });
    expect(preResult.outcome.status).toBe("refused");
    if (preResult.outcome.status === "refused") {
      expect(preResult.outcome.refusalCode).toBe("cancelled");
    }
    expect(preResult.committedSteps).toBe(0);
    expect(harness.executedSteps).toHaveLength(0);

    harness.setStepHook((_step, idx) => {
      if (idx === 1) {
        harness.bumpControlGeneration();
      }
      return undefined;
    });

    const takeoverResult = await runCuaBatch(harness.executor, {
      expectedControlGeneration: 1,
      steps: [
        { kind: "click", ref: "btn-start" },
        { kind: "type", ref: "input-email", text: "a@b.test" },
        { kind: "click", ref: "btn-submit" },
      ],
    });
    expect(takeoverResult.outcome.status).toBe("unknown");
    if (takeoverResult.outcome.status === "unknown") {
      expect(takeoverResult.outcome.reason).toBe("takeover_in_flight");
      expect(takeoverResult.outcome.prohibitAutoRetry).toBe(true);
    }
    expect(takeoverResult.committedSteps).toBe(1);
    expect(takeoverResult.ambiguousStepIndex).toBe(1);
    expect(harness.executedSteps).toEqual([
      { stepIndex: 0, kind: "click" },
      { stepIndex: 1, kind: "type" },
    ]);
  });

  it("advances across clean native unverifiable clicks while preserving per-step receipts and still halting on faults or takeover", async () => {
    const harness = createMockBatchHarness();
    harness.setStepHook((step, idx) => ({
      status: "unknown",
      reason: "unverifiable",
      message: `Sent, effect not verified: performed UIA Invoke on step ${idx} (${step.kind})`,
      prohibitAutoRetry: true,
      nativeStatus: "unverifiable",
    }));

    const okResult = await runCuaBatch(harness.executor, {
      expectedControlGeneration: 1,
      finalObserve: true,
      steps: [
        { stepId: "Two", kind: "click", ref: "btn-start" },
        { stepId: "Plus", kind: "click", ref: "btn-start" },
        { stepId: "Three", kind: "click", ref: "btn-submit" },
        { stepId: "Equals", kind: "click", ref: "btn-submit" },
      ],
    });

    expect(okResult.outcome.status).toBe("delivered");
    expect(okResult.outcome.nativeStatus).toBe("batch_delivered_unverified");
    expect(okResult.committedSteps).toBe(4);
    expect(okResult.totalSteps).toBe(4);
    expect(okResult.prohibitAutoRetry).toBe(false);
    expect(okResult.stepReceipts).toHaveLength(4);
    expect(okResult.stepReceipts.every((r) => r.outcome.status === "unknown")).toBe(true);
    expect(okResult.finalObservation).toBeDefined();

    // Mid-flight human takeover during an unverifiable step still upgrades to takeover_in_flight and halts.
    const takeoverHarness = createMockBatchHarness();
    takeoverHarness.setStepHook((_step, idx) => {
      if (idx === 1) takeoverHarness.bumpControlGeneration();
      return {
        status: "unknown",
        reason: "unverifiable",
        message: "Sent, effect not verified",
        prohibitAutoRetry: true,
        nativeStatus: "unverifiable",
      };
    });
    const takeoverRes = await runCuaBatch(takeoverHarness.executor, {
      expectedControlGeneration: 1,
      steps: [
        { kind: "click", ref: "btn-start" },
        { kind: "click", ref: "btn-start" },
        { kind: "click", ref: "btn-submit" },
      ],
    });
    expect(takeoverRes.outcome.status).toBe("unknown");
    if (takeoverRes.outcome.status === "unknown") {
      expect(takeoverRes.outcome.reason).toBe("takeover_in_flight");
      expect(takeoverRes.outcome.prohibitAutoRetry).toBe(true);
    }
    expect(takeoverRes.committedSteps).toBe(1);
    expect(takeoverRes.ambiguousStepIndex).toBe(1);
    expect(takeoverHarness.executedSteps).toHaveLength(2);

    // Timeout / suspected_noop / error-coded unknown outcomes still halt immediately.
    const timeoutHarness = createMockBatchHarness();
    timeoutHarness.setStepHook((_step, idx) => {
      if (idx === 0) {
        return {
          status: "unknown",
          reason: "unverifiable",
          message: "Sent, effect not verified",
          prohibitAutoRetry: true,
          nativeStatus: "unverifiable",
        };
      }
      return {
        status: "unknown",
        reason: "unverifiable",
        message: "Browser command timed out",
        prohibitAutoRetry: true,
        nativeStatus: "PreviewAutomationTimeoutError",
      };
    });
    const timeoutRes = await runCuaBatch(timeoutHarness.executor, {
      expectedControlGeneration: 1,
      steps: [
        { kind: "click", ref: "btn-start" },
        { kind: "click", ref: "btn-submit" },
        { kind: "press", key: "Enter" },
      ],
    });
    expect(timeoutRes.outcome.status).toBe("unknown");
    expect(timeoutRes.committedSteps).toBe(1);
    expect(timeoutRes.ambiguousStepIndex).toBe(1);
    expect(timeoutRes.prohibitAutoRetry).toBe(true);
    expect(timeoutHarness.executedSteps).toHaveLength(2);

    // Refusal after a dispatched unverifiable step reports partial (committedSteps=1), never refused(0).
    const partialHarness = createMockBatchHarness();
    partialHarness.setStepHook((_step, idx) => {
      if (idx === 0) {
        return {
          status: "unknown",
          reason: "unverifiable",
          message: "Sent, effect not verified",
          prohibitAutoRetry: true,
          nativeStatus: "unverifiable",
        };
      }
      return undefined;
    });
    const partialRes = await runCuaBatch(partialHarness.executor, {
      expectedControlGeneration: 1,
      steps: [
        { kind: "click", ref: "btn-start" },
        {
          kind: "click",
          ref: "btn-submit",
          expect: { rootId: "root-stale" },
        },
      ],
    });
    expect(partialRes.outcome.status).toBe("partial");
    expect(partialRes.committedSteps).toBe(1);
    expect(partialRes.failedStepIndex).toBe(1);
  });
});

describe("Stage 2: SessionInputArbiter", () => {
  it("serializes two concurrent desktop writers on the same (hostId, osSessionId) FIFO and cancels aborted waiters", async () => {
    const arbiter = new SessionInputArbiter();
    const events: string[] = [];
    const writer1Entered = createDeferred<void>();
    const writer1Release = createDeferred<void>();

    const p1 = arbiter.execute(
      {
        surface: "desktop",
        hostId: "mac-studio",
        osSessionId: "gui-501",
        targetId: "calc-window",
        agentSessionId: "agent-a",
      },
      async () => {
        events.push("w1:start");
        writer1Entered.resolve();
        await writer1Release.promise;
        events.push("w1:end");
        return deliveredOutcome({ data: "w1" });
      },
    );

    await writer1Entered.promise;

    const cancelledController = new AbortController();
    const pCancelled = arbiter.execute(
      {
        surface: "desktop",
        hostId: "mac-studio",
        osSessionId: "gui-501",
        targetId: "finder-window",
        agentSessionId: "agent-b",
        signal: cancelledController.signal,
      },
      async () => {
        events.push("wCancelled:should_not_run");
        return deliveredOutcome({ data: "cancelled" });
      },
    );

    const p2 = arbiter.execute(
      {
        surface: "desktop",
        hostId: "mac-studio",
        osSessionId: "gui-501",
        targetId: "notes-window",
        agentSessionId: "agent-c",
      },
      async () => {
        events.push("w2:start");
        events.push("w2:end");
        return deliveredOutcome({ data: "w2" });
      },
    );

    expect(
      formatArbiterLaneKey({
        surface: "desktop",
        hostId: "mac-studio",
        osSessionId: "gui-501",
        targetId: "calc-window",
      }),
    ).toBe("desktop:mac-studio:gui-501");

    cancelledController.abort("user_abort");
    const cancelledRes = await pCancelled;
    expect(cancelledRes.status).toBe("refused");
    if (cancelledRes.status === "refused") {
      expect(cancelledRes.refusalCode).toBe("cancelled");
    }

    expect(events).toEqual(["w1:start"]);
    writer1Release.resolve();

    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1.status).toBe("delivered");
    expect(res2.status).toBe("delivered");
    expect(events).toEqual(["w1:start", "w1:end", "w2:start", "w2:end"]);
  });

  it("runs browser, chrome, mobile, and desktop targets concurrently on independent lanes", async () => {
    const arbiter = new SessionInputArbiter();
    const allEntered = [
      createDeferred<void>(),
      createDeferred<void>(),
      createDeferred<void>(),
      createDeferred<void>(),
    ];
    const releaseAll = createDeferred<void>();
    let activeNow = 0;
    let peakConcurrency = 0;

    const runLane = (
      idx: number,
      surface: "browser" | "chrome" | "desktop" | "mobile",
      targetId: string,
    ) =>
      arbiter.execute(
        {
          surface,
          hostId: "mac-studio",
          targetId,
          ...(surface === "desktop" ? { osSessionId: "gui-501" } : {}),
          agentSessionId: `agent-${surface}`,
        },
        async () => {
          activeNow += 1;
          peakConcurrency = Math.max(peakConcurrency, activeNow);
          allEntered[idx]!.resolve();
          await releaseAll.promise;
          activeNow -= 1;
          return deliveredOutcome({ data: surface });
        },
      );

    const tasks = [
      runLane(0, "browser", "preview-tab-1"),
      runLane(1, "chrome", "chrome-tab-9"),
      runLane(2, "mobile", "iphone-16-sim"),
      runLane(3, "desktop", "calc-win"),
    ];

    await Promise.all(allEntered.map((d) => d.promise));
    expect(peakConcurrency).toBe(4);
    releaseAll.resolve();

    const outcomes = await Promise.all(tasks);
    expect(outcomes.every((o) => o.status === "delivered")).toBe(true);
  });

  it("rejects queued writers and blocks auto-resume on human takeover while bumping controlGeneration", async () => {
    const arbiter = new SessionInputArbiter();
    const target = {
      surface: "desktop" as const,
      hostId: "mac-studio",
      osSessionId: "gui-501",
      targetId: "calc-win",
    };
    const targetKey = formatArbiterTargetKey(target);

    const entered = createDeferred<void>();
    const release = createDeferred<void>();

    const inFlight = arbiter.execute({ ...target, agentSessionId: "agent-1" }, async () => {
      entered.resolve();
      await release.promise;
      return deliveredOutcome({ data: "done" });
    });

    await entered.promise;

    const queued = arbiter.execute({ ...target, agentSessionId: "agent-1" }, async () =>
      deliveredOutcome({ data: "should_not_execute" }),
    );

    const takeover = arbiter.takeHumanControl(targetKey);
    expect(takeover.controlGeneration).toBe(2);
    expect(takeover.rejectedQueuedCount).toBe(1);

    const queuedOutcome = await queued;
    expect(queuedOutcome.status).toBe("refused");
    if (queuedOutcome.status === "refused") {
      expect(queuedOutcome.refusalCode).toBe("stale_control_generation");
    }

    release.resolve();
    const inFlightOutcome = await inFlight;
    expect(inFlightOutcome.status).toBe("unknown");
    if (inFlightOutcome.status === "unknown") {
      expect(inFlightOutcome.reason).toBe("takeover_in_flight");
      expect(inFlightOutcome.prohibitAutoRetry).toBe(true);
    }

    const blockedResume = await arbiter.execute(
      { ...target, agentSessionId: "agent-1" },
      async () => deliveredOutcome({ data: "blocked" }),
    );
    expect(blockedResume.status).toBe("refused");

    const releasedState = arbiter.releaseHumanControl(targetKey);
    expect(releasedState.owner).toBeNull();
    expect(releasedState.controlGeneration).toBe(3);

    const resumed = await arbiter.execute(
      { ...target, agentSessionId: "agent-1", expectedControlGeneration: 3 },
      async () => deliveredOutcome({ data: "resumed" }),
    );
    expect(resumed.status).toBe("delivered");
  });

  it("cleans up disposable targets on onTurnEnded without ever closing user-owned tabs", async () => {
    const arbiter = new SessionInputArbiter();
    const cleanedUp: string[] = [];

    arbiter.registerTarget({
      surface: "browser",
      hostId: "local",
      targetId: "agent-ephemeral-tab",
      ownershipClass: "agent_disposable",
      owner: "session-42",
      onCleanup: (ctx) => {
        cleanedUp.push(`${ctx.targetKey}:${ctx.reason}`);
      },
    });

    arbiter.registerTarget({
      surface: "chrome",
      hostId: "local",
      targetId: "user-gmail-tab",
      ownershipClass: "user_owned",
      owner: "session-42",
      onCleanup: (ctx) => {
        cleanedUp.push(`FORBIDDEN_CLOSE:${ctx.targetKey}`);
      },
    });

    const report = await arbiter.onTurnEnded("session-42");
    expect(report.closedTargetKeys).toEqual(["browser:local:agent-ephemeral-tab"]);
    expect(report.retainedTargetKeys).toEqual(["chrome:local:user-gmail-tab"]);
    expect(cleanedUp).toEqual(["browser:local:agent-ephemeral-tab:turn_ended"]);
    expect(arbiter.getTargetState("browser:local:agent-ephemeral-tab")).toBeUndefined();

    const userTab = arbiter.getTargetState("chrome:local:user-gmail-tab");
    expect(userTab?.owner).toBeNull();

    const forceCloseAttempt = await arbiter.releaseTarget("chrome:local:user-gmail-tab", "close");
    expect(forceCloseAttempt.closed).toBe(false);
    expect(forceCloseAttempt.effectiveDisposition).toBe("retain");
    expect(cleanedUp).toEqual(["browser:local:agent-ephemeral-tab:turn_ended"]);
  });

  it("enforces single-controller leases and aborts active work cleanly on onRunCancelled", async () => {
    const arbiter = new SessionInputArbiter();
    const cleanedUp: string[] = [];
    const target = {
      surface: "browser" as const,
      hostId: "local",
      targetId: "ephemeral-checkout",
      ownershipClass: "agent_disposable" as const,
      onCleanup: (ctx: { readonly targetKey: string; readonly reason: string }) => {
        cleanedUp.push(`${ctx.targetKey}:${ctx.reason}`);
      },
    };

    const entered = createDeferred<void>();
    const neverFinish = createDeferred<void>();

    const activePromise = arbiter.execute(
      { ...target, agentSessionId: "agent-owner" },
      async (ctx) => {
        entered.resolve();
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener("abort", () => resolve(), { once: true });
          void neverFinish.promise.then(resolve);
        });
        return deliveredOutcome({ data: "late" });
      },
    );

    await entered.promise;

    const intruder = await arbiter.execute({ ...target, agentSessionId: "agent-other" }, async () =>
      deliveredOutcome({ data: "intruder" }),
    );
    expect(intruder.status).toBe("refused");
    if (intruder.status === "refused") {
      expect(intruder.refusalCode).toBe("permission_denied");
    }

    const cancelReport = await arbiter.onRunCancelled("agent-owner");
    expect(cancelReport.abortedActiveCount).toBe(1);
    expect(cancelReport.closedTargetKeys).toEqual(["browser:local:ephemeral-checkout"]);
    expect(cleanedUp).toEqual(["browser:local:ephemeral-checkout:run_cancelled"]);

    const activeOutcome = await activePromise;
    expect(activeOutcome.status).toBe("unknown");
    if (activeOutcome.status === "unknown") {
      expect(activeOutcome.reason).toBe("aborted_in_flight");
      expect(activeOutcome.prohibitAutoRetry).toBe(true);
    }
  });
});

describe("Stage 3: AnchoredTreeDiff", () => {
  it("captures Calculator View-menu +1 index shift and preserves raw U+200E LRM losslessly", () => {
    const before: AxTreeSnapshot = {
      targetId: "calc-win",
      rootId: "calc-root-1",
      revision: 1,
      isFrontmost: true,
      focusedId: "18",
      nodes: [
        { id: "0", parentId: null, siblingIndex: 0, role: "window", name: "Calculator" },
        { id: "17", parentId: "0", siblingIndex: 0, role: "button", name: "\u200EDigit 1" },
        { id: "18", parentId: "0", siblingIndex: 1, role: "button", name: "\u200EDigit 2" },
        { id: "28", parentId: "0", siblingIndex: 2, role: "button", name: "Close" },
      ],
    };

    const after: AxTreeSnapshot = {
      targetId: "calc-win",
      rootId: "calc-root-2",
      revision: 2,
      isFrontmost: true,
      focusedId: "18",
      nodes: [
        { id: "0", parentId: null, siblingIndex: 0, role: "window", name: "Calculator" },
        { id: "16", parentId: "0", siblingIndex: 0, role: "menuitem", name: "View" },
        { id: "17", parentId: "0", siblingIndex: 1, role: "button", name: "\u200EDigit 0" },
        { id: "18", parentId: "0", siblingIndex: 2, role: "button", name: "\u200EDigit 1" },
        { id: "28", parentId: "0", siblingIndex: 3, role: "button", name: "Show History" },
      ],
    };

    const delta = computeAnchoredDiff(before, after);
    const diffText = renderAnchoredDiffText(delta);

    expect(delta.rootChanged).toBe(true);
    expect(delta.added.map((n) => n.id)).toEqual(["16"]);
    expect(delta.updated.find((u) => u.id === "18")?.name).toBe("\u200EDigit 1");
    expect(diffText).toContain("rev=1 → 2");
    expect(diffText).toContain("root=calc-root-2 (was calc-root-1)");
    expect(diffText).toContain("\u200EDigit 1");

    const reconstructed = applyAnchoredDiff(before, delta);
    expect(reconstructed).toEqual(after);
    expect(reconstructed.nodes.find((n) => n.id === "18")?.name).toBe("\u200EDigit 1");
  });

  it("emits parent/sibling anchors on <details> expansion and reconstructs 100% losslessly", () => {
    const before: AxTreeSnapshot = {
      targetId: "page-1",
      rootId: "dom-v1",
      revision: 4,
      isFrontmost: true,
      focusedId: "8",
      nodes: [
        { id: "1", parentId: null, siblingIndex: 0, role: "document", name: "Fixture" },
        {
          id: "8",
          parentId: "1",
          siblingIndex: 0,
          role: "group",
          name: "Details",
          domId: "more-details",
          states: ["collapsed"],
        },
        { id: "9", parentId: "8", siblingIndex: 0, role: "button", name: "Summary" },
        {
          id: "10",
          parentId: "8",
          siblingIndex: 1,
          role: "text",
          name: "0",
          value: "initial",
          bounds: { x: 10, y: 20, width: 100, height: 24 },
        },
      ],
    };

    const after: AxTreeSnapshot = {
      targetId: "page-1",
      rootId: "dom-v2",
      revision: 5,
      isFrontmost: true,
      focusedId: "102",
      nodes: [
        { id: "1", parentId: null, siblingIndex: 0, role: "document", name: "Fixture" },
        {
          id: "8",
          parentId: "1",
          siblingIndex: 0,
          role: "group",
          name: "Details",
          domId: "more-details",
          states: ["expanded"],
        },
        { id: "9", parentId: "8", siblingIndex: 0, role: "button", name: "Summary" },
        { id: "10", parentId: "8", siblingIndex: 1, role: "text", name: "0" },
        { id: "102", parentId: "8", siblingIndex: 2, role: "text", name: "1" },
      ],
    };

    const delta = computeAnchoredDiff(before, after);
    const diffText = renderAnchoredDiffText(delta);

    expect(diffText).toContain("+ [under 8, idx 2] 102 text 1");
    expect(diffText).toContain("focus=102 (was 8)");
    expect(diffText).toContain("frontmost=true");

    const reconstructed = applyAnchoredDiff(before, delta);
    expect(reconstructed).toEqual(after);
    expect(reconstructed.nodes.find((n) => n.id === "10")?.value).toBeUndefined();
    expect(reconstructed.nodes.find((n) => n.id === "10")?.bounds).toBeUndefined();
  });

  it("maintains independent per-observer cursors and falls back with base_evicted on ring eviction", () => {
    const store = new AxTreeDiffStore({ maxSnapshotsPerTarget: 2 });

    const makeSnap = (rev: number, label: string): AxTreeSnapshot => ({
      targetId: "tab-7",
      rootId: "root-a",
      revision: rev,
      isFrontmost: true,
      focusedId: "n1",
      nodes: [
        { id: "0", parentId: null, siblingIndex: 0, role: "document", name: "App" },
        { id: "n1", parentId: "0", siblingIndex: 0, role: "button", name: label },
      ],
    });

    store.recordSnapshot(makeSnap(1, "Step 1"));
    const a1 = store.observeForObserver("tab-7", "reader-A");
    expect(a1?.mode).toBe("full");
    if (a1?.mode === "full") {
      expect(a1.fallbackReason).toBe("initial");
    }

    store.recordSnapshot(makeSnap(2, "Step 2"));
    const b1 = store.observeForObserver("tab-7", "reader-B");
    expect(b1?.mode).toBe("full");
    expect(store.getObserverRevision("tab-7", "reader-A")).toBe(1);
    expect(store.getObserverRevision("tab-7", "reader-B")).toBe(2);

    const a2 = store.observeForObserver("tab-7", "reader-A");
    expect(a2?.mode).toBe("diff");
    if (a2?.mode === "diff") {
      expect(a2.delta.baseRevision).toBe(1);
      expect(a2.delta.revision).toBe(2);
      expect(applyAnchoredDiff(a2.baseSnapshot, a2.delta)).toEqual(a2.snapshot);
    }

    store.recordSnapshot(makeSnap(3, "Step 3"));
    store.recordSnapshot(makeSnap(4, "Step 4"));
    expect(store.getBufferedRevisions("tab-7")).toEqual([3, 4]);

    const bEvicted = store.observeForObserver("tab-7", "reader-B");
    expect(bEvicted?.mode).toBe("full");
    if (bEvicted?.mode === "full") {
      expect(bEvicted.fallbackReason).toBe("base_evicted");
      expect(bEvicted.snapshot.revision).toBe(4);
    }
  });

  it("achieves >=80% byte reduction on a typical single-control delta", () => {
    const buildNodes = (statusLabel: string): AxNode[] => {
      const nodes: AxNode[] = [
        { id: "root", parentId: null, siblingIndex: 0, role: "document", name: "Workbench" },
      ];
      for (let i = 1; i <= 30; i += 1) {
        nodes.push({
          id: `ctrl-${i}`,
          parentId: "root",
          siblingIndex: i - 1,
          role: i === 15 ? "status" : "button",
          name: i === 15 ? statusLabel : `Toolbar Action ${i}`,
          states: ["enabled", "visible"],
          actions: ["press"],
          bounds: { x: i * 32, y: 40, width: 96, height: 32 },
        });
      }
      return nodes;
    };

    const snap1: AxTreeSnapshot = {
      targetId: "workbench",
      rootId: "root-stable",
      revision: 10,
      isFrontmost: true,
      focusedId: "ctrl-15",
      nodes: buildNodes("Idle"),
    };
    const snap2: AxTreeSnapshot = {
      targetId: "workbench",
      rootId: "root-stable",
      revision: 11,
      isFrontmost: true,
      focusedId: "ctrl-15",
      nodes: buildNodes("Saved"),
    };

    const fullBytes = utf8ByteLength(renderFullTreeText(snap2));
    const delta = computeAnchoredDiff(snap1, snap2);
    const diffBytes = utf8ByteLength(renderAnchoredDiffText(delta));
    const reductionRatio = 1 - diffBytes / fullBytes;

    expect(reductionRatio).toBeGreaterThanOrEqual(0.8);
    expect(applyAnchoredDiff(snap1, delta)).toEqual(snap2);
  });
});

describe("Stage 3: OutcomeSettler", () => {
  it("settles immediately on matching predicate (<30ms vs 358ms fixed sleep)", async () => {
    const result = await settleAfterAction({
      dispatchMs: 4,
      checkPredicate: () => true,
      quietWindowMs: 50,
      deadlineMs: 1200,
    });

    expect(result.settledBy).toBe("predicate");
    expect(result.firstChangeMs).toBe(0);
    expect(result.totalMs).toBeLessThan(30);
  });

  it("settles after burst mutations plus quietWindowMs using event subscription", async () => {
    const clock = createVirtualClock(100);
    let emitMutation: (() => void) | undefined;
    let unsubscribed = false;

    const promise = settleAfterAction({
      clock,
      dispatchMs: 5,
      quietWindowMs: 50,
      deadlineMs: 1200,
      subscribe: (onMutation) => {
        emitMutation = onMutation;
        return () => {
          unsubscribed = true;
        };
      },
    });

    clock.advanceBy(12);
    emitMutation?.();
    clock.advanceBy(20);
    emitMutation?.();
    clock.advanceBy(49);
    expect(unsubscribed).toBe(false);

    clock.advanceBy(1);
    const result = await promise;

    expect(unsubscribed).toBe(true);
    expect(clock.pendingCount()).toBe(0);
    expect(result.settledBy).toBe("quiet");
    expect(result.firstChangeMs).toBe(12);
    expect(result.settleMs).toBe(82);
    expect(result.totalMs).toBe(87);
    expect(result.mutationCount).toBe(2);
  });

  it("caps waiting at deadlineMs when no mutation settles", async () => {
    const clock = createVirtualClock(0);
    let unsubscribed = false;

    const promise = settleAfterAction({
      clock,
      dispatchMs: 10,
      quietWindowMs: 50,
      deadlineMs: 300,
      subscribe: () => () => {
        unsubscribed = true;
      },
    });

    clock.advanceBy(300);
    const result = await promise;

    expect(unsubscribed).toBe(true);
    expect(result.settledBy).toBe("deadline");
    expect(result.firstChangeMs).toBeNull();
    expect(result.settleMs).toBe(300);
    expect(result.totalMs).toBe(310);
  });

  it("exits immediately on AbortSignal and cleans up subscriptions and timers", async () => {
    const clock = createVirtualClock(0);
    const controller = new AbortController();
    let unsubscribed = false;

    const promise = settleAfterAction({
      clock,
      signal: controller.signal,
      deadlineMs: 1200,
      subscribe: () => () => {
        unsubscribed = true;
      },
    });

    clock.advanceBy(15);
    controller.abort("cancelled");
    const result = await promise;

    expect(unsubscribed).toBe(true);
    expect(clock.pendingCount()).toBe(0);
    expect(result.settledBy).toBe("aborted");
    expect(result.settleMs).toBe(15);
  });
});

describe("Stage 3: OutputHygiene", () => {
  it("sheds sections strictly in priority order within 20 KB budget and preserves accessibilityTree last", () => {
    expect(OUTPUT_SHEDDING_PRIORITY).toEqual([
      "actionTimeline",
      "networkEntries",
      "consoleEntries",
      "visibleText",
      "accessibilityTree",
    ]);

    const axTree =
      "AX FULL\n" + Array.from({ length: 80 }, (_, i) => `e${i} button Item ${i}`).join("\n");
    const visibleText = "v".repeat(13_000);
    const consoleEntries = "c".repeat(7_000);
    const networkEntries = "n".repeat(6_000);
    const actionTimeline = "t".repeat(6_000);

    const shed = shedOutputToBudget(
      {
        accessibilityTree: axTree,
        visibleText,
        consoleEntries,
        networkEntries,
        actionTimeline,
      },
      20_000,
      { artifactSpillPath: "/tmp/cua-spill-1.txt" },
    );

    expect(shed.totalBytes).toBeLessThanOrEqual(20_000);
    expect(shed.omittedSections).toEqual(["actionTimeline", "networkEntries", "consoleEntries"]);
    expect(shed.truncatedSections).toEqual([]);
    expect(shed.sections.accessibilityTree).toBe(axTree);
    expect(shed.sections.visibleText).toBe(visibleText);
    expect(shed.text).toContain("omitted: actionTimeline, networkEntries, consoleEntries");
    expect(shed.text).toContain("/tmp/cua-spill-1.txt");

    const shedVisibleToo = shedOutputToBudget(
      {
        accessibilityTree: "a".repeat(12_000),
        visibleText: "v".repeat(10_000),
        consoleEntries: "c".repeat(2_000),
      },
      15_000,
      { artifactSpillPath: "/tmp/cua-spill-vis.txt" },
    );
    expect(shedVisibleToo.totalBytes).toBeLessThanOrEqual(15_000);
    expect(shedVisibleToo.omittedSections).toEqual(["consoleEntries", "visibleText"]);
    expect(shedVisibleToo.truncatedSections).toEqual([]);
    expect(shedVisibleToo.sections.accessibilityTree).toBe("a".repeat(12_000));

    const hugeTreeOnly = shedOutputToBudget(
      {
        accessibilityTree: Array.from(
          { length: 400 },
          (_, i) => `ref-${i} button Control Number ${i} with description text`,
        ).join("\n"),
        visibleText: "x".repeat(5_000),
      },
      4_000,
      { artifactSpillPath: "/tmp/cua-spill-tree.txt" },
    );
    expect(hugeTreeOnly.totalBytes).toBeLessThanOrEqual(4_000);
    expect(hugeTreeOnly.omittedSections).toEqual(["visibleText"]);
    expect(hugeTreeOnly.truncatedSections).toEqual(["accessibilityTree"]);
    expect(hugeTreeOnly.sections.accessibilityTree).toContain("ref-0 button Control Number 0");
  });

  it("dynamically fences untrusted content with Math.max(3, longestBacktickRun + 1)", () => {
    const plain = fenceUntrusted("hello world", "text");
    expect(plain).toBe("```text\nhello world\n```");

    const triple = fenceUntrusted("before\n```js\nalert(1)\n```\nafter", "html");
    expect(triple.startsWith("````html\n")).toBe(true);
    expect(triple.endsWith("\n````")).toBe(true);

    const quad = fenceUntrusted("nested ```` ticks inside");
    expect(quad.startsWith("`````\n")).toBe(true);
    expect(quad.endsWith("\n`````")).toBe(true);
  });

  it("sanitizes lone UTF-16 surrogates while preserving valid emoji pairs and formats receipts", () => {
    const validEmoji = "\uD83D\uDE80";
    const loneHigh = "\uD800";
    const loneLow = "\uDC00";

    expect(sanitizeSurrogates(`ok ${validEmoji} ${loneHigh} ${loneLow}`)).toBe(
      `ok ${validEmoji} \uFFFD \uFFFD`,
    );

    const unknownReceipt = formatActionReceipt(
      unknownOutcome("aborted_in_flight", "Cancelled mid-flight"),
      {
        action: "cua_batch",
        surface: "desktop",
        targetId: "calc-win",
        controlGeneration: 3,
        committedSteps: 1,
        totalSteps: 3,
        ambiguousStepIndex: 1,
        newErrors: ["Console error: timeout"],
      },
    );
    expect(unknownReceipt).toContain("status=unknown");
    expect(unknownReceipt).toContain("reason=aborted_in_flight");
    expect(unknownReceipt).toContain("prohibitAutoRetry=true");
    expect(unknownReceipt).toContain("committed=1/3");
    expect(unknownReceipt).toContain("### New errors");

    const refusedReceipt = formatActionReceipt(refusedOutcome("stale_root_id", "Root changed"), {
      action: "cua_click",
      surface: "browser",
      targetId: "tab-1",
    });
    expect(refusedReceipt).toContain("status=refused code=stale_root_id retryable=false");
  });
});

describe("Stage 4: CuaToolCatalog (Golden Path)", () => {
  it("produces byte-stable Layer 0 Family Map under 2,000 bytes independent of input order", () => {
    const catalog = new CuaToolCatalog();

    const s1 = catalog.session({
      enabledSurfaces: ["mobile", "browser", "desktop", "chrome", "vault"],
    });
    const s2 = catalog.session({
      enabledSurfaces: ["vault", "chrome", "desktop", "browser", "mobile"],
    });

    expect(s1.instructions).toBe(s2.instructions);
    expect(s1.buildFamilyMapInstructions()).toBe(s2.buildFamilyMapInstructions());
    expect(utf8ByteLength(s1.instructions)).toBeLessThan(2_000);

    const browserOnly = catalog.session({ enabledSurfaces: ["browser"] });
    expect(utf8ByteLength(browserOnly.instructions)).toBeLessThan(2_000);
    expect(browserOnly.instructions).toContain("Not enabled in this session:");
    expect(browserOnly.instructions).toContain("chrome (");
    expect(browserOnly.instructions).toContain("desktop (");
    expect(browserOnly.instructions).toContain("mobile (");
    expect(browserOnly.instructions).toContain("vault (");
  });

  it("removes excluded tools from both schemas and family map and rejects unknown tool names", () => {
    expect(() => new CuaToolCatalog({ excludeTools: ["cua_storage"] })).toThrow(
      /Unknown tools in excludeTools/u,
    );

    const catalog = new CuaToolCatalog({
      excludeTools: ["cua_cookie_clear", "cua_find"],
    });
    const session = catalog.session({ enabledSurfaces: ["browser"] });

    expect(session.schemas.some((s) => s.name === "cua_find")).toBe(false);
    expect(session.instructions).not.toContain("cua_find");
    expect(session.instructions).not.toContain("cookie_clear");

    const storageSchema = session.schemas.find((s) => s.name === "cua_storage");
    expect(storageSchema).toBeDefined();
    const actionEnum = storageSchema?.inputSchema.properties["action"]?.["enum"] as
      | ReadonlyArray<string>
      | undefined;
    expect(actionEnum).not.toContain("cookie_clear");
    expect(actionEnum).toContain("cookie_list");
  });

  it("dispatches grouped family tools, sets anthropic/searchHint, and rewrites member names", async () => {
    const catalog = new CuaToolCatalog();
    const session = catalog.session({
      enabledSurfaces: ["browser", "chrome", "desktop", "mobile", "vault"],
    });

    const familyNames = [
      "cua_inspect",
      "cua_diff",
      "cua_storage",
      "cua_desktop",
      "cua_mobile",
      "cua_batch",
      "cua_vault",
    ];
    for (const name of familyNames) {
      const schema = session.schemas.find((s) => s.name === name);
      expect(schema).toBeDefined();
      expect(schema?._meta?.["anthropic/searchHint"]).toBeTruthy();
    }

    expect(
      session.schemas.every((s) => typeof s._meta?.["anthropic/searchHint"] === "string"),
    ).toBe(true);

    const calls: Array<{
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
    }> = [];
    const dispatchRes = await session.dispatch(
      "cua_inspect",
      { action: "css_rules", ref: "e5", includeInherited: true },
      (tool, args) => {
        calls.push({ tool, args });
        return { text: "Inspected via cua_css_rules; next try cua_dom_snapshot" };
      },
    );

    expect(dispatchRes.isError).toBeUndefined();
    expect(calls).toEqual([{ tool: "cua_css_rules", args: { ref: "e5", includeInherited: true } }]);
    expect(dispatchRes.text).toBe(
      "Inspected via cua_inspect action=css_rules; next try cua_inspect action=dom",
    );

    const directMemberRes = await session.dispatch("cua_dom_snapshot", {}, () => ({
      text: "nope",
    }));
    expect(directMemberRes.isError).toBe(true);
    expect(directMemberRes.text).toContain("cua_inspect action=dom");
  });

  it("bounds every progressive topic doc to <= 3,200 bytes and serves them via cua_docs", async () => {
    const topics = listTopicDocs();
    expect(topics.length).toBeGreaterThanOrEqual(8);

    for (const topic of topics) {
      const doc = getTopicDoc(topic);
      expect(doc).toBeDefined();
      expect(doc!.bytes).toBeLessThanOrEqual(3_200);
      expect(doc!.bytes).toBeLessThanOrEqual(3_072);
      expect(CUA_TOPIC_DOCS[topic].bytes).toBe(utf8ByteLength(doc!.content));
    }

    const catalog = new CuaToolCatalog();
    const session = catalog.session({ enabledSurfaces: ["browser"] });
    const docsRes = await session.dispatch("cua_docs", { topic: "batch" }, () => ({
      text: "should_not_delegate",
    }));
    expect(docsRes.isError).toBeUndefined();
    expect(docsRes.text).toContain("# cua_batch Guide");

    const vaultDoc = getTopicDoc("vault")!;
    expect(vaultDoc.content).toContain("request_secret");
    expect(vaultDoc.content).toContain("fillSecretRef");
    expect(vaultDoc.content).not.toContain("cua_vault");
    expect(getTopicDoc("desktop")!.content).toContain("codexNativeCuaCoexistence");
  });

  it("produces self-teaching runtime errors for bracketed refs, disabled surfaces, and unknown outcomes", async () => {
    expect(extractStrippedRef("[ref=e5]")).toBe("e5");
    expect(extractStrippedRef("ref=slot-18")).toBe("slot-18");
    expect(extractStrippedRef("e5")).toBeUndefined();

    const catalog = new CuaToolCatalog();
    const session = catalog.session({ enabledSurfaces: ["browser"] });

    const bracketRefRes = await session.dispatch("cua_click", { ref: "[ref=e5]" }, () => ({
      text: "should_not_run",
    }));
    expect(bracketRefRes.isError).toBe(true);
    expect(bracketRefRes.text).toContain('Pass the bare ref "e5"');
    expect(bracketRefRes.text).toContain('cua_docs(topic="refs")');

    const disabledSurfaceRes = await session.dispatch(
      "cua_desktop",
      { action: "list_windows" },
      () => ({ text: "should_not_run" }),
    );
    expect(disabledSurfaceRes.isError).toBe(true);
    expect(disabledSurfaceRes.text).toContain('Surface "desktop"');
    expect(disabledSurfaceRes.text).toContain('cua_docs(topic="desktop")');

    const unknownHint = formatSelfTeachingError({
      code: "aborted_in_flight",
      message: "Step 1 aborted mid-flight",
    });
    expect(unknownHint).toContain("Do NOT auto-retry");
    expect(unknownHint).toContain('cua_docs(topic="errors")');

    const badActionRes = await session.dispatch("cua_inspect", { action: "bogus" }, () => ({
      text: "nope",
    }));
    expect(badActionRes.isError).toBe(true);
    expect(badActionRes.text).toContain("Valid actions: dom, style, layout, css_rules.");

    const unusedParamRes = await session.dispatch(
      "cua_inspect",
      { action: "dom", includeInherited: true },
      () => ({ text: "nope" }),
    );
    expect(unusedParamRes.isError).toBe(true);
    expect(unusedParamRes.text).toContain('"includeInherited"');
    expect(unusedParamRes.text).toContain("Expected signature:");
  });
});
