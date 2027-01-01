/**
 * Stage 2 Per-OS-Session Physical Input Arbiter.
 * Serializes desktop input per `(hostId, osSessionId)`, runs browser/mobile targets concurrently,
 * and enforces single-controller target leases, human takeover, and safe lifecycle cleanup.
 */

import {
  dispatchWithAbortGuard,
  refusedOutcome,
  type CuaActionOutcome,
  type CuaRefusedOutcome,
  type CuaSurface,
} from "../contract.ts";

export type TargetOwner = string | "human" | null;
export type TargetOwnershipClass = "agent_disposable" | "user_owned";
export type TargetReleaseDisposition = "close" | "retain" | "handoff";

export interface ArbiterTargetDescriptor {
  readonly surface: CuaSurface;
  readonly hostId: string;
  readonly targetId: string;
  readonly osSessionId?: string | undefined;
}

export interface TargetCleanupContext {
  readonly targetKey: string;
  readonly surface: CuaSurface;
  readonly hostId: string;
  readonly targetId: string;
  readonly reason: "release_close" | "run_cancelled" | "turn_ended";
}

export type TargetCleanupCallback = (context: TargetCleanupContext) => Promise<void> | void;

export interface RegisterTargetOptions extends ArbiterTargetDescriptor {
  readonly ownershipClass?: TargetOwnershipClass | undefined;
  readonly owner?: TargetOwner | undefined;
  readonly initialControlGeneration?: number | undefined;
  readonly onCleanup?: TargetCleanupCallback | undefined;
}

export interface ArbiterTargetState {
  readonly targetKey: string;
  readonly laneKey: string;
  readonly surface: CuaSurface;
  readonly hostId: string;
  readonly targetId: string;
  readonly osSessionId?: string | undefined;
  readonly owner: TargetOwner;
  readonly ownershipClass: TargetOwnershipClass;
  readonly controlGeneration: number;
  readonly queuedCount: number;
  readonly activeOperation: boolean;
}

export interface ArbiterExecuteRequest extends ArbiterTargetDescriptor {
  readonly agentSessionId: string;
  readonly expectedControlGeneration?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly ownershipClass?: TargetOwnershipClass | undefined;
  readonly onCleanup?: TargetCleanupCallback | undefined;
}

export interface ArbiterLeaseContext {
  readonly targetKey: string;
  readonly laneKey: string;
  readonly controlGeneration: number;
  readonly signal: AbortSignal;
}

export interface ReleaseTargetResult {
  readonly targetKey: string;
  readonly requestedDisposition: TargetReleaseDisposition;
  readonly effectiveDisposition: TargetReleaseDisposition;
  readonly closed: boolean;
  readonly controlGeneration: number;
  readonly rejectedQueuedCount: number;
  readonly owner: TargetOwner;
}

export interface SessionCleanupReport {
  readonly sessionId: string;
  readonly cancelledQueuedCount: number;
  readonly abortedActiveCount: number;
  readonly closedTargetKeys: ReadonlyArray<string>;
  readonly retainedTargetKeys: ReadonlyArray<string>;
}

export function formatArbiterTargetKey(target: ArbiterTargetDescriptor): string {
  return `${target.surface}:${target.hostId}:${target.targetId}`;
}

export function formatArbiterLaneKey(target: ArbiterTargetDescriptor): string {
  if (target.surface === "desktop") {
    return `desktop:${target.hostId}:${target.osSessionId ?? "default"}`;
  }
  return `${target.surface}:${target.hostId}:${target.targetId}`;
}

interface LaneWaiter {
  readonly targetKey: string;
  readonly agentSessionId: string;
  settled: boolean;
  readonly grant: () => void;
  readonly reject: (outcome: CuaRefusedOutcome) => void;
  readonly detachAbort: () => void;
}

interface LaneState {
  active: boolean;
  readonly queue: LaneWaiter[];
}

interface MutableTargetRecord {
  readonly targetKey: string;
  readonly laneKey: string;
  readonly surface: CuaSurface;
  readonly hostId: string;
  readonly targetId: string;
  readonly osSessionId: string | undefined;
  owner: TargetOwner;
  ownershipClass: TargetOwnershipClass;
  controlGeneration: number;
  activeOperation: boolean;
  readonly cleanupCallbacks: Set<TargetCleanupCallback>;
}

interface ActiveExecutionRecord {
  readonly targetKey: string;
  readonly agentSessionId: string;
  readonly controller: AbortController;
}

function linkAbortSignals(
  parentSignal: AbortSignal | undefined,
  internalController: AbortController,
): () => void {
  if (parentSignal === undefined) {
    return () => {};
  }
  if (parentSignal.aborted) {
    internalController.abort(parentSignal.reason);
    return () => {};
  }
  const onAbort = () => {
    internalController.abort(parentSignal.reason);
  };
  parentSignal.addEventListener("abort", onAbort, { once: true });
  return () => {
    parentSignal.removeEventListener("abort", onAbort);
  };
}

export class SessionInputArbiter {
  private readonly targets = new Map<string, MutableTargetRecord>();
  private readonly lanes = new Map<string, LaneState>();
  private readonly activeExecutions = new Set<ActiveExecutionRecord>();

  registerTarget(options: RegisterTargetOptions): ArbiterTargetState {
    const targetKey = formatArbiterTargetKey(options);
    const existing = this.targets.get(targetKey);
    if (existing !== undefined) {
      if (options.onCleanup !== undefined) {
        existing.cleanupCallbacks.add(options.onCleanup);
      }
      if (options.ownershipClass !== undefined && existing.ownershipClass !== "user_owned") {
        existing.ownershipClass = options.ownershipClass;
      }
      return this.snapshotTarget(existing);
    }

    const record: MutableTargetRecord = {
      targetKey,
      laneKey: formatArbiterLaneKey(options),
      surface: options.surface,
      hostId: options.hostId,
      targetId: options.targetId,
      osSessionId: options.osSessionId,
      owner: options.owner ?? null,
      ownershipClass: options.ownershipClass ?? "user_owned",
      controlGeneration: options.initialControlGeneration ?? 1,
      activeOperation: false,
      cleanupCallbacks: new Set(options.onCleanup !== undefined ? [options.onCleanup] : []),
    };
    this.targets.set(targetKey, record);
    return this.snapshotTarget(record);
  }

  getTargetState(target: ArbiterTargetDescriptor | string): ArbiterTargetState | undefined {
    const key = typeof target === "string" ? target : formatArbiterTargetKey(target);
    const record = this.targets.get(key);
    return record !== undefined ? this.snapshotTarget(record) : undefined;
  }

  listTargets(): ReadonlyArray<ArbiterTargetState> {
    const result: ArbiterTargetState[] = [];
    for (const record of this.targets.values()) {
      result.push(this.snapshotTarget(record));
    }
    return result;
  }

  async execute<TData>(
    request: ArbiterExecuteRequest,
    operation: (ctx: ArbiterLeaseContext) => Promise<CuaActionOutcome<TData>>,
  ): Promise<CuaActionOutcome<TData>> {
    if (request.signal?.aborted) {
      return refusedOutcome("cancelled", "Action cancelled before entering arbiter queue", {
        details: { phase: "pre_queue", targetKey: formatArbiterTargetKey(request) },
      });
    }

    const record = this.ensureTarget(request);
    const preAuthRefusal = this.checkAuthorization(record, request);
    if (preAuthRefusal !== undefined) {
      return preAuthRefusal;
    }

    const acquired = await this.acquireLane(record, request.agentSessionId, request.signal);
    if (!acquired.ok) {
      return acquired.outcome;
    }

    const internalController = new AbortController();
    const unlinkAbort = linkAbortSignals(request.signal, internalController);
    const activeEntry: ActiveExecutionRecord = {
      targetKey: record.targetKey,
      agentSessionId: request.agentSessionId,
      controller: internalController,
    };

    try {
      const postAcquireRefusal = this.checkAuthorization(record, request);
      if (postAcquireRefusal !== undefined) {
        return postAcquireRefusal;
      }

      if (record.owner === null) {
        record.owner = request.agentSessionId;
      }

      const startGeneration = record.controlGeneration;
      record.activeOperation = true;
      this.activeExecutions.add(activeEntry);

      return await dispatchWithAbortGuard(
        {
          signal: internalController.signal,
          expectedControlGeneration: startGeneration,
        },
        () => ({ controlGeneration: record.controlGeneration }),
        () =>
          operation({
            targetKey: record.targetKey,
            laneKey: record.laneKey,
            controlGeneration: startGeneration,
            signal: internalController.signal,
          }),
      );
    } finally {
      this.activeExecutions.delete(activeEntry);
      record.activeOperation = false;
      unlinkAbort();
      acquired.release();
    }
  }

  takeHumanControl(target: ArbiterTargetDescriptor | string): {
    readonly targetKey: string;
    readonly controlGeneration: number;
    readonly rejectedQueuedCount: number;
  } {
    const key = typeof target === "string" ? target : formatArbiterTargetKey(target);
    let record = this.targets.get(key);
    if (record === undefined && typeof target !== "string") {
      this.registerTarget(target);
      record = this.targets.get(key);
    }
    if (record === undefined) {
      throw new Error(`Cannot take human control of unregistered target "${key}"`);
    }

    record.controlGeneration += 1;
    record.owner = "human";

    const refusal = refusedOutcome(
      "stale_control_generation",
      `Human takeover engaged on "${record.targetKey}"; queued agent action rejected`,
      {
        details: {
          reason: "human_takeover",
          targetKey: record.targetKey,
          owner: "human",
          controlGeneration: record.controlGeneration,
        },
      },
    );

    const rejectedQueuedCount = this.rejectQueuedWaiters(
      (waiter) => waiter.targetKey === record.targetKey,
      refusal,
    );

    return {
      targetKey: record.targetKey,
      controlGeneration: record.controlGeneration,
      rejectedQueuedCount,
    };
  }

  releaseHumanControl(
    target: ArbiterTargetDescriptor | string,
    options?: { readonly nextOwner?: string | null | undefined },
  ): ArbiterTargetState {
    const key = typeof target === "string" ? target : formatArbiterTargetKey(target);
    const record = this.targets.get(key);
    if (record === undefined) {
      throw new Error(`Cannot release human control of unregistered target "${key}"`);
    }

    record.controlGeneration += 1;
    record.owner = options?.nextOwner ?? null;
    return this.snapshotTarget(record);
  }

  async releaseTarget(
    target: ArbiterTargetDescriptor | string,
    disposition: TargetReleaseDisposition,
    options?: {
      readonly nextOwner?: TargetOwner | undefined;
      readonly cleanupReason?: TargetCleanupContext["reason"] | undefined;
    },
  ): Promise<ReleaseTargetResult> {
    const key = typeof target === "string" ? target : formatArbiterTargetKey(target);
    const record = this.targets.get(key);
    if (record === undefined) {
      return {
        targetKey: key,
        requestedDisposition: disposition,
        effectiveDisposition: "retain",
        closed: false,
        controlGeneration: 0,
        rejectedQueuedCount: 0,
        owner: null,
      };
    }

    record.controlGeneration += 1;
    const effectiveDisposition: TargetReleaseDisposition =
      disposition === "close" && record.ownershipClass === "user_owned" ? "retain" : disposition;

    const rejectedQueuedCount = this.rejectQueuedWaiters(
      (waiter) => waiter.targetKey === record.targetKey,
      refusedOutcome(
        "cancelled",
        `Target "${record.targetKey}" released (${effectiveDisposition})`,
        {
          details: {
            targetKey: record.targetKey,
            disposition: effectiveDisposition,
            controlGeneration: record.controlGeneration,
          },
        },
      ),
    );

    if (effectiveDisposition === "handoff") {
      record.owner = options?.nextOwner !== undefined ? options.nextOwner : "human";
      return {
        targetKey: record.targetKey,
        requestedDisposition: disposition,
        effectiveDisposition,
        closed: false,
        controlGeneration: record.controlGeneration,
        rejectedQueuedCount,
        owner: record.owner,
      };
    }

    record.owner = null;

    if (effectiveDisposition === "close") {
      const cleanupContext: TargetCleanupContext = {
        targetKey: record.targetKey,
        surface: record.surface,
        hostId: record.hostId,
        targetId: record.targetId,
        reason: options?.cleanupReason ?? "release_close",
      };
      const callbacks = Array.from(record.cleanupCallbacks);
      for (const callback of callbacks) {
        await callback(cleanupContext);
      }
      record.cleanupCallbacks.clear();
      this.targets.delete(record.targetKey);
      return {
        targetKey: record.targetKey,
        requestedDisposition: disposition,
        effectiveDisposition: "close",
        closed: true,
        controlGeneration: record.controlGeneration,
        rejectedQueuedCount,
        owner: null,
      };
    }

    return {
      targetKey: record.targetKey,
      requestedDisposition: disposition,
      effectiveDisposition: "retain",
      closed: false,
      controlGeneration: record.controlGeneration,
      rejectedQueuedCount,
      owner: null,
    };
  }

  async onTurnEnded(sessionId: string): Promise<SessionCleanupReport> {
    return this.cleanupSession(sessionId, "turn_ended", false);
  }

  async onRunCancelled(sessionId: string): Promise<SessionCleanupReport> {
    return this.cleanupSession(sessionId, "run_cancelled", true);
  }

  private async cleanupSession(
    sessionId: string,
    reason: "run_cancelled" | "turn_ended",
    abortActive: boolean,
  ): Promise<SessionCleanupReport> {
    let cancelledQueuedCount = this.rejectQueuedWaiters(
      (waiter) => waiter.agentSessionId === sessionId,
      refusedOutcome("cancelled", `Session "${sessionId}" ended (${reason})`, {
        details: { sessionId, reason },
      }),
    );

    let abortedActiveCount = 0;
    if (abortActive) {
      const activeList = Array.from(this.activeExecutions);
      for (const active of activeList) {
        if (active.agentSessionId === sessionId && !active.controller.signal.aborted) {
          abortedActiveCount += 1;
          active.controller.abort(`Session "${sessionId}" cancelled`);
        }
      }
    }

    const ownedTargets: MutableTargetRecord[] = [];
    for (const record of this.targets.values()) {
      if (record.owner === sessionId) {
        ownedTargets.push(record);
      }
    }

    const closedTargetKeys: string[] = [];
    const retainedTargetKeys: string[] = [];

    for (const record of ownedTargets) {
      const disposition: TargetReleaseDisposition =
        record.ownershipClass === "agent_disposable" ? "close" : "retain";
      const result = await this.releaseTarget(record.targetKey, disposition, {
        cleanupReason: reason,
      });
      cancelledQueuedCount += result.rejectedQueuedCount;
      if (result.closed) {
        closedTargetKeys.push(record.targetKey);
      } else {
        retainedTargetKeys.push(record.targetKey);
      }
    }

    return {
      sessionId,
      cancelledQueuedCount,
      abortedActiveCount,
      closedTargetKeys,
      retainedTargetKeys,
    };
  }

  private ensureTarget(request: ArbiterExecuteRequest): MutableTargetRecord {
    const key = formatArbiterTargetKey(request);
    let record = this.targets.get(key);
    if (record === undefined) {
      this.registerTarget({
        surface: request.surface,
        hostId: request.hostId,
        targetId: request.targetId,
        ...(request.osSessionId !== undefined ? { osSessionId: request.osSessionId } : {}),
        ...(request.ownershipClass !== undefined ? { ownershipClass: request.ownershipClass } : {}),
        ...(request.onCleanup !== undefined ? { onCleanup: request.onCleanup } : {}),
      });
      record = this.targets.get(key)!;
    } else if (request.onCleanup !== undefined) {
      record.cleanupCallbacks.add(request.onCleanup);
    }
    return record;
  }

  private checkAuthorization(
    record: MutableTargetRecord,
    request: ArbiterExecuteRequest,
  ): CuaRefusedOutcome | undefined {
    if (record.owner === "human") {
      return refusedOutcome(
        "stale_control_generation",
        `Target "${record.targetKey}" is under human control; wait for explicit release`,
        {
          details: {
            reason: "human_takeover",
            targetKey: record.targetKey,
            owner: "human",
            controlGeneration: record.controlGeneration,
          },
        },
      );
    }

    if (record.owner !== null && record.owner !== request.agentSessionId) {
      return refusedOutcome(
        "permission_denied",
        `Target "${record.targetKey}" is already leased by agent session "${record.owner}"`,
        {
          details: {
            targetKey: record.targetKey,
            currentOwner: record.owner,
            requestedBy: request.agentSessionId,
          },
        },
      );
    }

    if (
      request.expectedControlGeneration !== undefined &&
      request.expectedControlGeneration !== record.controlGeneration
    ) {
      return refusedOutcome(
        "stale_control_generation",
        `Stale controlGeneration for "${record.targetKey}": expected ${request.expectedControlGeneration}, observed ${record.controlGeneration}`,
        {
          details: {
            targetKey: record.targetKey,
            expectedControlGeneration: request.expectedControlGeneration,
            observedControlGeneration: record.controlGeneration,
          },
        },
      );
    }

    return undefined;
  }

  private getOrCreateLane(laneKey: string): LaneState {
    let lane = this.lanes.get(laneKey);
    if (lane === undefined) {
      lane = { active: false, queue: [] };
      this.lanes.set(laneKey, lane);
    }
    return lane;
  }

  private acquireLane(
    record: MutableTargetRecord,
    agentSessionId: string,
    signal: AbortSignal | undefined,
  ): Promise<
    | { readonly ok: true; readonly release: () => void }
    | { readonly ok: false; readonly outcome: CuaRefusedOutcome }
  > {
    if (signal?.aborted) {
      return Promise.resolve({
        ok: false,
        outcome: refusedOutcome("cancelled", "Action cancelled before acquiring lane lease", {
          details: { phase: "queued", targetKey: record.targetKey, laneKey: record.laneKey },
        }),
      });
    }

    const lane = this.getOrCreateLane(record.laneKey);
    const makeRelease = () => () => {
      this.releaseLane(record.laneKey, lane);
    };

    if (!lane.active && lane.queue.length === 0) {
      lane.active = true;
      return Promise.resolve({ ok: true, release: makeRelease() });
    }

    return new Promise((resolve) => {
      const onAbort = () => {
        if (waiter.settled) {
          return;
        }
        waiter.settled = true;
        const index = lane.queue.indexOf(waiter);
        if (index !== -1) {
          lane.queue.splice(index, 1);
        }
        waiter.detachAbort();
        resolve({
          ok: false,
          outcome: refusedOutcome("cancelled", "Queued action cancelled before acquiring lease", {
            details: { phase: "queued", targetKey: record.targetKey, laneKey: record.laneKey },
          }),
        });
      };

      const waiter: LaneWaiter = {
        targetKey: record.targetKey,
        agentSessionId,
        settled: false,
        grant: () => {
          if (waiter.settled) {
            return;
          }
          waiter.settled = true;
          waiter.detachAbort();
          resolve({ ok: true, release: makeRelease() });
        },
        reject: (outcome) => {
          if (waiter.settled) {
            return;
          }
          waiter.settled = true;
          waiter.detachAbort();
          resolve({ ok: false, outcome });
        },
        detachAbort: () => {
          signal?.removeEventListener("abort", onAbort);
        },
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      lane.queue.push(waiter);
    });
  }

  private releaseLane(laneKey: string, lane: LaneState): void {
    while (lane.queue.length > 0) {
      const next = lane.queue.shift();
      if (next !== undefined && !next.settled) {
        next.grant();
        return;
      }
    }
    lane.active = false;
    if (lane.queue.length === 0) {
      this.lanes.delete(laneKey);
    }
  }

  private rejectQueuedWaiters(
    predicate: (waiter: LaneWaiter) => boolean,
    outcome: CuaRefusedOutcome,
  ): number {
    let rejected = 0;
    for (const [laneKey, lane] of this.lanes.entries()) {
      for (let i = lane.queue.length - 1; i >= 0; i -= 1) {
        const waiter = lane.queue[i];
        if (waiter !== undefined && !waiter.settled && predicate(waiter)) {
          lane.queue.splice(i, 1);
          waiter.reject(outcome);
          rejected += 1;
        }
      }
      if (!lane.active && lane.queue.length === 0) {
        this.lanes.delete(laneKey);
      }
    }
    return rejected;
  }

  private snapshotTarget(record: MutableTargetRecord): ArbiterTargetState {
    const lane = this.lanes.get(record.laneKey);
    let queuedCount = 0;
    if (lane !== undefined) {
      for (const waiter of lane.queue) {
        if (!waiter.settled && waiter.targetKey === record.targetKey) {
          queuedCount += 1;
        }
      }
    }
    return {
      targetKey: record.targetKey,
      laneKey: record.laneKey,
      surface: record.surface,
      hostId: record.hostId,
      targetId: record.targetId,
      ...(record.osSessionId !== undefined ? { osSessionId: record.osSessionId } : {}),
      owner: record.owner,
      ownershipClass: record.ownershipClass,
      controlGeneration: record.controlGeneration,
      queuedCount,
      activeOperation: record.activeOperation,
    };
  }
}
