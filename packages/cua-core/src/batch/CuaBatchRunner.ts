/**
 * Stage 2 declarative `cua_batch` runner with per-step precondition guards,
 * strict partial-execution receipts, and fail-closed abort/takeover semantics.
 */

import {
  CuaEgressGate,
  checkPreDispatch,
  classifyPostDispatchAbort,
  deliveredOutcome,
  dispatchWithAbortGuard,
  normalizeElementName,
  normalizeElementRole,
  partialOutcome,
  refusedOutcome,
  unknownOutcome,
  validateTargetRef,
  type CuaActionOutcome,
  type CuaCoordinateUnit,
  type CuaDispatchContext,
  type CuaPoint,
  type CuaRefusedOutcome,
  type CuaSurface,
  type CuaTargetRef,
  type CuaUnknownOutcome,
} from "../contract.ts";

export interface CuaBatchElementExpectation {
  readonly ref: string;
  readonly role?: string | undefined;
  readonly normalizedName?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface CuaBatchStepExpectation {
  readonly rootId?: string | undefined;
  readonly controlGeneration?: number | undefined;
  readonly observationRevision?: number | undefined;
  readonly element?: CuaBatchElementExpectation | undefined;
  readonly urlIncludes?: string | undefined;
}

interface CuaBatchStepBase {
  readonly stepId?: string | undefined;
  readonly label?: string | undefined;
  readonly expect?: CuaBatchStepExpectation | undefined;
  readonly targetRef?: CuaTargetRef | undefined;
}

export interface CuaBatchClickStep extends CuaBatchStepBase {
  readonly kind: "click";
  readonly ref?: string | undefined;
  readonly point?: CuaPoint | undefined;
  readonly pointUnit?: CuaCoordinateUnit | undefined;
  readonly button?: "left" | "middle" | "right" | undefined;
  readonly clickCount?: number | undefined;
  readonly modifiers?: ReadonlyArray<string> | undefined;
}

export interface CuaBatchTypeStep extends CuaBatchStepBase {
  readonly kind: "type";
  readonly text: string;
  readonly ref?: string | undefined;
  readonly clearFirst?: boolean | undefined;
  readonly submit?: boolean | undefined;
}

export interface CuaBatchSetValueStep extends CuaBatchStepBase {
  readonly kind: "setValue";
  readonly ref: string;
  readonly value: string;
}

export interface CuaBatchPressStep extends CuaBatchStepBase {
  readonly kind: "press";
  readonly key: string;
  readonly modifiers?: ReadonlyArray<string> | undefined;
  readonly ref?: string | undefined;
}

export interface CuaBatchScrollStep extends CuaBatchStepBase {
  readonly kind: "scroll";
  readonly deltaX?: number | undefined;
  readonly deltaY?: number | undefined;
  readonly ref?: string | undefined;
  readonly point?: CuaPoint | undefined;
}

export interface CuaBatchDragStep extends CuaBatchStepBase {
  readonly kind: "drag";
  readonly fromRef?: string | undefined;
  readonly toRef?: string | undefined;
  readonly fromPoint?: CuaPoint | undefined;
  readonly toPoint?: CuaPoint | undefined;
  readonly pointUnit?: CuaCoordinateUnit | undefined;
}

export interface CuaBatchInvokeMenuStep extends CuaBatchStepBase {
  readonly kind: "invokeMenu";
  readonly path: ReadonlyArray<string>;
}

export interface CuaBatchSelectStep extends CuaBatchStepBase {
  readonly kind: "select";
  readonly ref: string;
  readonly values: ReadonlyArray<string>;
}

export interface CuaBatchWaitStep extends CuaBatchStepBase {
  readonly kind: "wait";
  readonly waitForText?: string | undefined;
  readonly waitForGoneText?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly quietWindowMs?: number | undefined;
}

export interface CuaBatchObserveStep extends CuaBatchStepBase {
  readonly kind: "observe";
  readonly includeScreenshot?: boolean | undefined;
  readonly includeAccessibilityTree?: boolean | undefined;
}

export interface CuaBatchFillSecretRefStep extends CuaBatchStepBase {
  readonly kind: "fillSecretRef";
  readonly ref: string;
  readonly secretRef: string;
  readonly submit?: boolean | undefined;
}

export type CuaBatchStep =
  | CuaBatchClickStep
  | CuaBatchDragStep
  | CuaBatchFillSecretRefStep
  | CuaBatchInvokeMenuStep
  | CuaBatchObserveStep
  | CuaBatchPressStep
  | CuaBatchScrollStep
  | CuaBatchSelectStep
  | CuaBatchSetValueStep
  | CuaBatchTypeStep
  | CuaBatchWaitStep;

export type CuaBatchStepKind = CuaBatchStep["kind"];

export interface CuaBatchObservedElement {
  readonly ref: string;
  readonly role: string;
  readonly name?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly automationId?: string | undefined;
}

export interface CuaBatchLiveState {
  readonly surface?: CuaSurface | undefined;
  readonly hostId?: string | undefined;
  readonly targetId?: string | undefined;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly rootId?: string | undefined;
  readonly url?: string | undefined;
  readonly elements?:
    | ReadonlyArray<CuaBatchObservedElement>
    | ReadonlyMap<string, CuaBatchObservedElement>
    | undefined;
  readonly getElement?: ((ref: string) => CuaBatchObservedElement | undefined) | undefined;
}

export interface CuaBatchStepDispatchContext extends CuaDispatchContext {
  readonly stepIndex: number;
  readonly totalSteps: number;
  readonly targetRef?: CuaTargetRef | undefined;
}

export interface CuaBatchFinalObserveOptions {
  readonly includeScreenshot?: boolean | undefined;
  readonly includeAccessibilityTree?: boolean | undefined;
}

export interface CuaBatchExecutor {
  readonly egressGate?: CuaEgressGate | undefined;
  getLiveState(): CuaBatchLiveState | Promise<CuaBatchLiveState>;
  executeStep(step: CuaBatchStep, ctx: CuaBatchStepDispatchContext): Promise<CuaActionOutcome>;
  observe?(
    options: CuaBatchFinalObserveOptions,
    ctx: CuaBatchStepDispatchContext,
  ): Promise<CuaActionOutcome>;
}

export interface CuaBatchStepReceipt {
  readonly stepIndex: number;
  readonly stepId?: string | undefined;
  readonly kind: CuaBatchStepKind;
  readonly label?: string | undefined;
  readonly phase: "pre_dispatch" | "dispatched";
  readonly outcome: CuaActionOutcome;
  readonly controlGenerationBefore: number;
  readonly observationRevisionBefore: number;
  readonly controlGenerationAfter?: number | undefined;
  readonly observationRevisionAfter?: number | undefined;
}

export interface CuaBatchOutcomeSummary {
  readonly committedSteps: number;
  readonly totalSteps: number;
  readonly failedStepIndex?: number | undefined;
  readonly ambiguousStepIndex?: number | undefined;
  readonly stepReceipts: ReadonlyArray<CuaBatchStepReceipt>;
  readonly finalObservation?: unknown;
  readonly finalObservationSuppressed?: boolean | undefined;
  readonly finalObservationSuppressionOutcome?: CuaRefusedOutcome | undefined;
}

export interface CuaBatchResult {
  readonly outcome: CuaActionOutcome<CuaBatchOutcomeSummary>;
  readonly committedSteps: number;
  readonly totalSteps: number;
  readonly failedStepIndex?: number | undefined;
  readonly ambiguousStepIndex?: number | undefined;
  readonly prohibitAutoRetry: boolean;
  readonly stepReceipts: ReadonlyArray<CuaBatchStepReceipt>;
  readonly finalObservation?: unknown;
  readonly finalObservationSuppressed: boolean;
  readonly finalObservationSuppressionOutcome?: CuaRefusedOutcome | undefined;
}

export interface CuaBatchRequest {
  readonly steps: ReadonlyArray<CuaBatchStep>;
  readonly targetRef?: CuaTargetRef | undefined;
  readonly expectedControlGeneration?: number | undefined;
  readonly expectedObservationRevision?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly egressGate?: CuaEgressGate | undefined;
  readonly finalObserve?: boolean | CuaBatchFinalObserveOptions | undefined;
}

export interface CuaBatchRunnerOptions {
  readonly egressGate?: CuaEgressGate | undefined;
}

function resolveLiveElement(
  state: CuaBatchLiveState,
  ref: string,
): CuaBatchObservedElement | undefined {
  if (state.getElement !== undefined) {
    return state.getElement(ref);
  }
  if (state.elements === undefined) {
    return undefined;
  }
  if ("get" in state.elements) {
    return state.elements.get(ref);
  }
  for (const element of state.elements) {
    if (element.ref === ref) {
      return element;
    }
  }
  return undefined;
}

export function verifyStepExpectation(
  expectation: CuaBatchStepExpectation,
  liveState: CuaBatchLiveState,
  stepIndex: number,
): CuaRefusedOutcome | undefined {
  if (
    expectation.controlGeneration !== undefined &&
    expectation.controlGeneration !== liveState.controlGeneration
  ) {
    return refusedOutcome(
      "stale_control_generation",
      `Batch step ${stepIndex} precondition failed: expected controlGeneration ${expectation.controlGeneration}, observed ${liveState.controlGeneration}`,
      {
        details: {
          stepIndex,
          expectedControlGeneration: expectation.controlGeneration,
          observedControlGeneration: liveState.controlGeneration,
        },
      },
    );
  }

  if (
    expectation.observationRevision !== undefined &&
    expectation.observationRevision !== liveState.observationRevision
  ) {
    return refusedOutcome(
      "stale_observation_revision",
      `Batch step ${stepIndex} precondition failed: expected observationRevision ${expectation.observationRevision}, observed ${liveState.observationRevision}`,
      {
        details: {
          stepIndex,
          expectedObservationRevision: expectation.observationRevision,
          observedObservationRevision: liveState.observationRevision,
        },
      },
    );
  }

  if (expectation.rootId !== undefined && expectation.rootId !== liveState.rootId) {
    return refusedOutcome(
      "stale_root_id",
      `Batch step ${stepIndex} precondition failed: expected rootId "${expectation.rootId}", observed "${liveState.rootId ?? ""}"`,
      {
        details: {
          stepIndex,
          expectedRootId: expectation.rootId,
          observedRootId: liveState.rootId ?? null,
        },
      },
    );
  }

  if (expectation.urlIncludes !== undefined) {
    const currentUrl = liveState.url ?? "";
    if (!currentUrl.includes(expectation.urlIncludes)) {
      return refusedOutcome(
        "target_mismatch",
        `Batch step ${stepIndex} precondition failed: URL "${currentUrl}" does not include "${expectation.urlIncludes}"`,
        {
          details: {
            stepIndex,
            expectedUrlIncludes: expectation.urlIncludes,
            observedUrl: currentUrl,
          },
        },
      );
    }
  }

  if (expectation.element !== undefined) {
    const expectedEl = expectation.element;
    const liveEl = resolveLiveElement(liveState, expectedEl.ref);
    if (liveEl === undefined) {
      return refusedOutcome(
        "target_not_found",
        `Batch step ${stepIndex} precondition failed: element "${expectedEl.ref}" not found`,
        {
          details: {
            stepIndex,
            ref: expectedEl.ref,
          },
        },
      );
    }

    if (expectedEl.role !== undefined) {
      const expectedRole = normalizeElementRole(expectedEl.role);
      const observedRole = normalizeElementRole(liveEl.role);
      if (expectedRole !== observedRole) {
        return refusedOutcome(
          "fingerprint_mismatch",
          `Batch step ${stepIndex} element "${expectedEl.ref}" role mismatch: expected "${expectedRole}", observed "${observedRole}"`,
          {
            details: { stepIndex, ref: expectedEl.ref, expectedRole, observedRole },
          },
        );
      }
    }

    if (expectedEl.normalizedName !== undefined) {
      const expectedName = normalizeElementName(expectedEl.normalizedName);
      const observedName = liveEl.name !== undefined ? normalizeElementName(liveEl.name) : "";
      if (expectedName !== observedName) {
        return refusedOutcome(
          "fingerprint_mismatch",
          `Batch step ${stepIndex} element "${expectedEl.ref}" name mismatch: expected "${expectedName}", observed "${observedName}"`,
          {
            details: { stepIndex, ref: expectedEl.ref, expectedName, observedName },
          },
        );
      }
    }

    if (expectedEl.enabled !== undefined && liveEl.enabled !== expectedEl.enabled) {
      return refusedOutcome(
        "fingerprint_mismatch",
        `Batch step ${stepIndex} element "${expectedEl.ref}" enabled mismatch: expected ${String(expectedEl.enabled)}, observed ${String(liveEl.enabled)}`,
        {
          details: {
            stepIndex,
            ref: expectedEl.ref,
            expectedEnabled: expectedEl.enabled,
            observedEnabled: liveEl.enabled ?? null,
          },
        },
      );
    }
  }

  return undefined;
}

function checkObserveEgress(
  gate: CuaEgressGate | undefined,
  options: CuaBatchFinalObserveOptions,
): CuaRefusedOutcome | undefined {
  if (gate === undefined) {
    return undefined;
  }
  const observeCheck = gate.assertEgressAllowed("observe");
  if (!observeCheck.allowed) {
    return observeCheck.outcome;
  }
  if (options.includeScreenshot === true) {
    const screenshotCheck = gate.assertEgressAllowed("screenshot");
    if (!screenshotCheck.allowed) {
      return screenshotCheck.outcome;
    }
  }
  return undefined;
}

function buildPartialResult(
  committedSteps: number,
  totalSteps: number,
  failedStepIndex: number,
  stepReceipts: ReadonlyArray<CuaBatchStepReceipt>,
  reasonMessage: string,
  nativeStatus?: string,
  nativeCode?: string,
): CuaBatchResult {
  const summary: CuaBatchOutcomeSummary = {
    committedSteps,
    totalSteps,
    failedStepIndex,
    stepReceipts,
  };
  return {
    outcome: partialOutcome(
      `Batch stopped at step ${failedStepIndex} after committing ${committedSteps}/${totalSteps} step(s): ${reasonMessage}`,
      {
        data: summary,
        ...(nativeStatus !== undefined ? { nativeStatus } : {}),
        ...(nativeCode !== undefined ? { nativeCode } : {}),
      },
    ),
    committedSteps,
    totalSteps,
    failedStepIndex,
    prohibitAutoRetry: false,
    stepReceipts,
    finalObservationSuppressed: false,
  };
}

function buildUnknownResult(
  committedSteps: number,
  totalSteps: number,
  ambiguousStepIndex: number,
  stepReceipts: ReadonlyArray<CuaBatchStepReceipt>,
  stepUnknown: CuaUnknownOutcome,
  stepKind: CuaBatchStepKind,
): CuaBatchResult {
  return {
    outcome: unknownOutcome(
      stepUnknown.reason,
      `Batch halted at step ${ambiguousStepIndex} (${stepKind}) with ambiguous outcome after committing ${committedSteps}/${totalSteps} step(s): ${stepUnknown.message}`,
      {
        ...(stepUnknown.nativeStatus !== undefined
          ? { nativeStatus: stepUnknown.nativeStatus }
          : {}),
        ...(stepUnknown.nativeCode !== undefined ? { nativeCode: stepUnknown.nativeCode } : {}),
        details: {
          committedSteps,
          totalSteps,
          ambiguousStepIndex,
          stepKind,
          ...(stepUnknown.details !== undefined ? { stepDetails: stepUnknown.details } : {}),
        },
      },
    ),
    committedSteps,
    totalSteps,
    ambiguousStepIndex,
    prohibitAutoRetry: true,
    stepReceipts,
    finalObservationSuppressed: false,
  };
}

/**
 * Clean native desktop actuator sends (`cua-driver` `ActionEffect::Unverifiable`
 * with no error code) carry no built-in value readback on buttons/keys, so
 * `cua_batch` advances through them while preserving each step's `unverifiable`
 * receipt and still halting on timeouts, no-ops, aborts, takeovers, or faults.
 */
export function isBatchContinuableUnverifiableStep(outcome: CuaActionOutcome): boolean {
  return (
    outcome.status === "unknown" &&
    outcome.reason === "unverifiable" &&
    outcome.nativeStatus === "unverifiable" &&
    outcome.nativeCode === undefined
  );
}

export class CuaBatchRunner {
  private readonly executor: CuaBatchExecutor;
  private readonly defaultEgressGate: CuaEgressGate | undefined;

  constructor(executor: CuaBatchExecutor, options?: CuaBatchRunnerOptions) {
    this.executor = executor;
    this.defaultEgressGate = options?.egressGate;
  }

  async run(request: CuaBatchRequest): Promise<CuaBatchResult> {
    const totalSteps = request.steps.length;
    const stepReceipts: CuaBatchStepReceipt[] = [];
    const egressGate = request.egressGate ?? this.defaultEgressGate ?? this.executor.egressGate;
    const batchExpectedGen =
      request.expectedControlGeneration ?? request.targetRef?.controlGeneration;
    const batchExpectedRev =
      request.expectedObservationRevision ?? request.targetRef?.observationRevision;

    let committedSteps = 0;
    let unverifiedSteps = 0;

    if (totalSteps === 0) {
      const initialState = await this.executor.getLiveState();
      const preRefusal = checkPreDispatch(
        {
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
          expectedControlGeneration: batchExpectedGen ?? initialState.controlGeneration,
          ...(batchExpectedRev !== undefined
            ? { expectedObservationRevision: batchExpectedRev }
            : {}),
        },
        initialState.controlGeneration,
        initialState.observationRevision,
      );
      if (preRefusal !== undefined) {
        return {
          outcome: preRefusal,
          committedSteps: 0,
          totalSteps: 0,
          failedStepIndex: 0,
          prohibitAutoRetry: false,
          stepReceipts,
          finalObservationSuppressed: false,
        };
      }
      return this.completeWithOptionalObserve(
        request,
        egressGate,
        initialState,
        0,
        0,
        stepReceipts,
      );
    }

    for (let stepIndex = 0; stepIndex < totalSteps; stepIndex += 1) {
      const step = request.steps[stepIndex];
      if (step === undefined) {
        break;
      }

      const liveBefore = await this.executor.getLiveState();
      const expectedGen =
        step.expect?.controlGeneration ??
        step.targetRef?.controlGeneration ??
        batchExpectedGen ??
        liveBefore.controlGeneration;
      const expectedRev =
        step.expect?.observationRevision ??
        step.targetRef?.observationRevision ??
        (stepIndex === 0 ? batchExpectedRev : undefined);

      const preRefusal = this.checkStepPreconditions(
        step,
        stepIndex,
        request,
        liveBefore,
        expectedGen,
        expectedRev,
        egressGate,
      );

      if (preRefusal !== undefined) {
        stepReceipts.push({
          stepIndex,
          ...(step.stepId !== undefined ? { stepId: step.stepId } : {}),
          kind: step.kind,
          ...(step.label !== undefined ? { label: step.label } : {}),
          phase: "pre_dispatch",
          outcome: preRefusal,
          controlGenerationBefore: liveBefore.controlGeneration,
          observationRevisionBefore: liveBefore.observationRevision,
        });

        if (committedSteps === 0) {
          return {
            outcome: preRefusal,
            committedSteps: 0,
            totalSteps,
            failedStepIndex: stepIndex,
            prohibitAutoRetry: false,
            stepReceipts,
            finalObservationSuppressed: false,
          };
        }

        return buildPartialResult(
          committedSteps,
          totalSteps,
          stepIndex,
          stepReceipts,
          preRefusal.message,
          preRefusal.nativeStatus,
          preRefusal.nativeCode,
        );
      }

      let latestObservedGen = liveBefore.controlGeneration;
      let latestObservedRev = liveBefore.observationRevision;
      let liveAfter: CuaBatchLiveState | undefined;

      const stepTargetRef = step.targetRef ?? request.targetRef;
      const dispatchCtx: CuaBatchStepDispatchContext = {
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
        expectedControlGeneration: expectedGen,
        ...(expectedRev !== undefined ? { expectedObservationRevision: expectedRev } : {}),
        stepIndex,
        totalSteps,
        ...(stepTargetRef !== undefined ? { targetRef: stepTargetRef } : {}),
      };

      let stepOutcome = await dispatchWithAbortGuard(
        dispatchCtx,
        () => ({
          controlGeneration: latestObservedGen,
          observationRevision: latestObservedRev,
        }),
        async () => {
          const outcome = await this.executor.executeStep(step, dispatchCtx);
          if (
            outcome.status === "delivered" ||
            outcome.status === "partial" ||
            isBatchContinuableUnverifiableStep(outcome)
          ) {
            liveAfter = await this.executor.getLiveState();
            latestObservedGen = liveAfter.controlGeneration;
            latestObservedRev = liveAfter.observationRevision;
          }
          return outcome;
        },
      );

      if (isBatchContinuableUnverifiableStep(stepOutcome)) {
        if (request.signal?.aborted) {
          stepOutcome = classifyPostDispatchAbort(request.signal.reason);
        } else if (liveAfter !== undefined && liveAfter.controlGeneration !== expectedGen) {
          stepOutcome = unknownOutcome(
            "takeover_in_flight",
            `Control generation changed during in-flight action (${expectedGen} -> ${liveAfter.controlGeneration}); outcome cannot be assumed safe to retry`,
            {
              nativeStatus: stepOutcome.nativeStatus,
              nativeCode: stepOutcome.nativeCode,
              details: {
                expectedControlGeneration: expectedGen,
                observedControlGeneration: liveAfter.controlGeneration,
              },
            },
          );
        }
      }

      stepReceipts.push({
        stepIndex,
        ...(step.stepId !== undefined ? { stepId: step.stepId } : {}),
        kind: step.kind,
        ...(step.label !== undefined ? { label: step.label } : {}),
        phase: "dispatched",
        outcome: stepOutcome,
        controlGenerationBefore: liveBefore.controlGeneration,
        observationRevisionBefore: liveBefore.observationRevision,
        ...(liveAfter !== undefined
          ? {
              controlGenerationAfter: liveAfter.controlGeneration,
              observationRevisionAfter: liveAfter.observationRevision,
            }
          : {}),
      });

      if (stepOutcome.status === "delivered") {
        committedSteps += 1;
        continue;
      }

      if (isBatchContinuableUnverifiableStep(stepOutcome)) {
        committedSteps += 1;
        unverifiedSteps += 1;
        continue;
      }

      if (stepOutcome.status === "unknown") {
        return buildUnknownResult(
          committedSteps,
          totalSteps,
          stepIndex,
          stepReceipts,
          stepOutcome,
          step.kind,
        );
      }

      if (stepOutcome.status === "refused") {
        if (committedSteps === 0) {
          return {
            outcome: stepOutcome,
            committedSteps: 0,
            totalSteps,
            failedStepIndex: stepIndex,
            prohibitAutoRetry: false,
            stepReceipts,
            finalObservationSuppressed: false,
          };
        }
        return buildPartialResult(
          committedSteps,
          totalSteps,
          stepIndex,
          stepReceipts,
          stepOutcome.message,
          stepOutcome.nativeStatus,
          stepOutcome.nativeCode,
        );
      }

      return buildPartialResult(
        committedSteps,
        totalSteps,
        stepIndex,
        stepReceipts,
        stepOutcome.message,
        stepOutcome.nativeStatus,
        stepOutcome.nativeCode,
      );
    }

    const finalLiveState = await this.executor.getLiveState();
    return this.completeWithOptionalObserve(
      request,
      egressGate,
      finalLiveState,
      committedSteps,
      totalSteps,
      stepReceipts,
      unverifiedSteps,
    );
  }

  private checkStepPreconditions(
    step: CuaBatchStep,
    stepIndex: number,
    request: CuaBatchRequest,
    liveBefore: CuaBatchLiveState,
    expectedGen: number,
    expectedRev: number | undefined,
    egressGate: CuaEgressGate | undefined,
  ): CuaRefusedOutcome | undefined {
    const dispatchPreRefusal = checkPreDispatch(
      {
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
        expectedControlGeneration: expectedGen,
        ...(expectedRev !== undefined ? { expectedObservationRevision: expectedRev } : {}),
      },
      liveBefore.controlGeneration,
      liveBefore.observationRevision,
    );
    if (dispatchPreRefusal !== undefined) {
      return dispatchPreRefusal;
    }

    if (step.kind === "observe") {
      const observeRefusal = checkObserveEgress(egressGate, {
        ...(step.includeScreenshot !== undefined
          ? { includeScreenshot: step.includeScreenshot }
          : {}),
        ...(step.includeAccessibilityTree !== undefined
          ? { includeAccessibilityTree: step.includeAccessibilityTree }
          : {}),
      });
      if (observeRefusal !== undefined) {
        return observeRefusal;
      }
    }

    const targetRefToCheck = step.targetRef ?? (stepIndex === 0 ? request.targetRef : undefined);
    if (
      targetRefToCheck !== undefined &&
      liveBefore.surface !== undefined &&
      liveBefore.hostId !== undefined &&
      liveBefore.targetId !== undefined
    ) {
      const liveEl =
        targetRefToCheck.opaqueRef !== undefined
          ? resolveLiveElement(liveBefore, targetRefToCheck.opaqueRef)
          : undefined;
      const targetCheck = validateTargetRef(targetRefToCheck, {
        surface: liveBefore.surface,
        hostId: liveBefore.hostId,
        targetId: liveBefore.targetId,
        controlGeneration: liveBefore.controlGeneration,
        observationRevision: liveBefore.observationRevision,
        ...(liveBefore.rootId !== undefined ? { rootId: liveBefore.rootId } : {}),
        ...(liveEl !== undefined
          ? {
              opaqueRef: liveEl.ref,
              fingerprint: {
                role: liveEl.role,
                ...(liveEl.name !== undefined ? { name: liveEl.name } : {}),
                ...(liveEl.enabled !== undefined ? { enabled: liveEl.enabled } : {}),
                ...(liveEl.automationId !== undefined ? { automationId: liveEl.automationId } : {}),
              },
            }
          : {}),
      });
      if (!targetCheck.ok) {
        return targetCheck.outcome;
      }
    }

    if (step.expect !== undefined) {
      return verifyStepExpectation(step.expect, liveBefore, stepIndex);
    }

    return undefined;
  }

  private async completeWithOptionalObserve(
    request: CuaBatchRequest,
    egressGate: CuaEgressGate | undefined,
    liveState: CuaBatchLiveState,
    committedSteps: number,
    totalSteps: number,
    stepReceipts: ReadonlyArray<CuaBatchStepReceipt>,
    unverifiedSteps = 0,
  ): Promise<CuaBatchResult> {
    const deliveredNativeStatus =
      unverifiedSteps > 0 ? "batch_delivered_unverified" : "batch_delivered";
    const deliveredMessage =
      unverifiedSteps > 0
        ? `Batch dispatched ${committedSteps}/${totalSteps} step(s) (${unverifiedSteps} native step(s) reported unverifiable effect; verify postcondition via observation)`
        : undefined;

    if (request.finalObserve === undefined || request.finalObserve === false) {
      const summary: CuaBatchOutcomeSummary = {
        committedSteps,
        totalSteps,
        stepReceipts,
      };
      return {
        outcome: deliveredOutcome({
          data: summary,
          nativeStatus: deliveredNativeStatus,
          ...(deliveredMessage !== undefined ? { message: deliveredMessage } : {}),
        }),
        committedSteps,
        totalSteps,
        prohibitAutoRetry: false,
        stepReceipts,
        finalObservationSuppressed: false,
      };
    }

    const observeOptions: CuaBatchFinalObserveOptions =
      request.finalObserve === true ? { includeAccessibilityTree: true } : request.finalObserve;

    const egressRefusal = checkObserveEgress(egressGate, observeOptions);
    if (egressRefusal !== undefined) {
      const summary: CuaBatchOutcomeSummary = {
        committedSteps,
        totalSteps,
        stepReceipts,
        finalObservationSuppressed: true,
        finalObservationSuppressionOutcome: egressRefusal,
      };
      return {
        outcome: deliveredOutcome({
          data: summary,
          nativeStatus: "batch_delivered_observe_suppressed",
          message: "Batch committed; final observation suppressed by active egress gate",
        }),
        committedSteps,
        totalSteps,
        prohibitAutoRetry: false,
        stepReceipts,
        finalObservationSuppressed: true,
        finalObservationSuppressionOutcome: egressRefusal,
      };
    }

    const observeCtx: CuaBatchStepDispatchContext = {
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
      expectedControlGeneration:
        request.expectedControlGeneration ??
        request.targetRef?.controlGeneration ??
        liveState.controlGeneration,
      stepIndex: totalSteps,
      totalSteps,
      ...(request.targetRef !== undefined ? { targetRef: request.targetRef } : {}),
    };

    const obsOutcome =
      this.executor.observe !== undefined
        ? await this.executor.observe(observeOptions, observeCtx)
        : await this.executor.executeStep(
            {
              kind: "observe",
              ...observeOptions,
            },
            observeCtx,
          );

    if (
      obsOutcome.status === "refused" &&
      (obsOutcome.refusalCode === "egress_blocked_sensitive" ||
        obsOutcome.refusalCode === "egress_blocked_secret_taint")
    ) {
      const summary: CuaBatchOutcomeSummary = {
        committedSteps,
        totalSteps,
        stepReceipts,
        finalObservationSuppressed: true,
        finalObservationSuppressionOutcome: obsOutcome,
      };
      return {
        outcome: deliveredOutcome({
          data: summary,
          nativeStatus: "batch_delivered_observe_suppressed",
          message: "Batch committed; final observation suppressed by active egress gate",
        }),
        committedSteps,
        totalSteps,
        prohibitAutoRetry: false,
        stepReceipts,
        finalObservationSuppressed: true,
        finalObservationSuppressionOutcome: obsOutcome,
      };
    }

    const finalObservation = obsOutcome.status === "delivered" ? obsOutcome.data : undefined;
    const summary: CuaBatchOutcomeSummary = {
      committedSteps,
      totalSteps,
      stepReceipts,
      ...(finalObservation !== undefined ? { finalObservation } : {}),
      finalObservationSuppressed: false,
    };

    return {
      outcome: deliveredOutcome({
        data: summary,
        nativeStatus: deliveredNativeStatus,
        ...(deliveredMessage !== undefined ? { message: deliveredMessage } : {}),
      }),
      committedSteps,
      totalSteps,
      prohibitAutoRetry: false,
      stepReceipts,
      ...(finalObservation !== undefined ? { finalObservation } : {}),
      finalObservationSuppressed: false,
    };
  }
}

export async function runCuaBatch(
  executor: CuaBatchExecutor,
  request: CuaBatchRequest,
): Promise<CuaBatchResult> {
  const runner = new CuaBatchRunner(executor);
  return runner.run(request);
}
