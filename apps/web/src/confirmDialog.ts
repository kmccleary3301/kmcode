import type { ConfirmDialogOptions, ConfirmDialogVariant } from "@t3tools/contracts";

export type ConfirmDialogState =
  | { readonly status: "idle" }
  | {
      readonly status: "confirming";
      readonly message: string;
      readonly variant: ConfirmDialogVariant;
    }
  | {
      readonly status: "closing";
      readonly message: string;
      readonly variant: ConfirmDialogVariant;
    };

type ConfirmDialogOwner = object | null;

type PendingConfirmation = {
  readonly message: string;
  readonly variant: ConfirmDialogVariant;
  readonly owner: ConfirmDialogOwner;
  readonly resolve: (confirmed: boolean) => void;
};

const idleState: ConfirmDialogState = { status: "idle" };
let state: ConfirmDialogState = idleState;
let stateOwner: ConfirmDialogOwner = null;
let activeConfirmation: PendingConfirmation | null = null;
let queuedConfirmations: PendingConfirmation[] = [];
const registeredHosts = new Map<ConfirmDialogOwner, number>();
const listeners = new Set<() => void>();

function defaultOwner(): ConfirmDialogOwner {
  return typeof window === "undefined" ? null : window;
}

function publish(next: ConfirmDialogState, owner: ConfirmDialogOwner = null): void {
  state = next;
  stateOwner = next.status === "idle" ? null : owner;
  for (const listener of listeners) listener();
}

function resolvePendingConfirmations(confirmed: boolean): void {
  activeConfirmation?.resolve(confirmed);
  for (const confirmation of queuedConfirmations) confirmation.resolve(confirmed);
  activeConfirmation = null;
  queuedConfirmations = [];
}

function showNextConfirmation(): void {
  const next = queuedConfirmations.shift();
  if (!next) {
    publish(idleState);
    return;
  }
  activeConfirmation = next;
  publish({ status: "confirming", message: next.message, variant: next.variant }, next.owner);
}

function registeredHostCount(): number {
  let count = 0;
  for (const ownerCount of registeredHosts.values()) count += ownerCount;
  return count;
}

export function readConfirmDialogState(
  owner: ConfirmDialogOwner = defaultOwner(),
): ConfirmDialogState {
  return state.status === "idle" || stateOwner === owner ? state : idleState;
}

export function subscribeConfirmDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Registers a themed confirmation host for one window. */
export function registerConfirmDialogHost(owner: ConfirmDialogOwner = defaultOwner()): () => void {
  registeredHosts.set(owner, (registeredHosts.get(owner) ?? 0) + 1);
  let registered = true;

  return () => {
    if (!registered) return;
    registered = false;
    const remainingHosts = (registeredHosts.get(owner) ?? 1) - 1;
    if (remainingHosts > 0) registeredHosts.set(owner, remainingHosts);
    else registeredHosts.delete(owner);

    const hadActiveConfirmation = activeConfirmation?.owner === owner;
    if (hadActiveConfirmation) {
      activeConfirmation?.resolve(false);
      activeConfirmation = null;
    }
    const remaining: PendingConfirmation[] = [];
    for (const confirmation of queuedConfirmations) {
      if (confirmation.owner === owner) confirmation.resolve(false);
      else remaining.push(confirmation);
    }
    queuedConfirmations = remaining;

    if (registeredHostCount() === 0) {
      resolvePendingConfirmations(false);
      publish(idleState);
      return;
    }
    if (hadActiveConfirmation || (state.status === "closing" && stateOwner === owner)) {
      showNextConfirmation();
    }
  };
}

/** Requests a themed confirmation; undefined means no host owns this window. */
export function requestConfirmDialog(
  message: string,
  options?: ConfirmDialogOptions,
  owner: ConfirmDialogOwner = defaultOwner(),
): Promise<boolean> | undefined {
  if ((registeredHosts.get(owner) ?? 0) === 0) return undefined;

  return new Promise<boolean>((resolve) => {
    const pending = {
      message,
      variant: options?.variant ?? "default",
      owner,
      resolve,
    } satisfies PendingConfirmation;
    if (activeConfirmation || state.status === "closing") {
      queuedConfirmations.push(pending);
      return;
    }

    activeConfirmation = pending;
    publish({ status: "confirming", message, variant: pending.variant }, owner);
  });
}

/** True while a confirmation is shown, closing, or waiting to be shown. */
export function isConfirmDialogActive(): boolean {
  return state.status !== "idle" || activeConfirmation !== null || queuedConfirmations.length > 0;
}

export function respondToConfirmDialog(
  confirmed: boolean,
  owner: ConfirmDialogOwner = defaultOwner(),
): void {
  if (state.status !== "confirming" || !activeConfirmation || activeConfirmation.owner !== owner) {
    return;
  }

  const confirmation = activeConfirmation;
  activeConfirmation = null;
  confirmation.resolve(confirmed);
  publish({ status: "closing", message: state.message, variant: state.variant }, owner);
}

export function completeConfirmDialogClose(owner: ConfirmDialogOwner = defaultOwner()): void {
  if (state.status !== "closing" || stateOwner !== owner) return;
  showNextConfirmation();
}

export function resetConfirmDialogForTests(): void {
  resolvePendingConfirmations(false);
  registeredHosts.clear();
  publish(idleState);
  listeners.clear();
}
