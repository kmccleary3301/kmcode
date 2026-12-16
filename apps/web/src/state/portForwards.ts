import { useAtomValue } from "@effect/atom-react";
import {
  allowsPreviewTunnel,
  type DesktopPortForward,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import type { ConnectionTarget } from "@t3tools/client-runtime/connection";

import { tunnelsEnvironmentLoopback } from "../browser/browserTargetResolver";
import { m } from "../i18n/messages";
import { environmentAtomList } from "./environmentAtomList";
import { environmentSession } from "./session";

import {
  createInitialPortForwardingPolicyState,
  type PortForwardingPolicyState,
} from "./portForwardingPolicy";

type EnvironmentPortMap = Map<EnvironmentId, PortForwardingPolicyState>;

const autoForwardingPolicies: EnvironmentPortMap = new Map();
const discoveredPortsByEnvironment = new Map<EnvironmentId, ReadonlySet<number>>();

export function getPortForwardingPolicyState(environmentId: EnvironmentId) {
  const current = autoForwardingPolicies.get(environmentId);
  if (current) return current;
  const initial = createInitialPortForwardingPolicyState();
  autoForwardingPolicies.set(environmentId, initial);
  return initial;
}

export function setPortForwardingPolicyState(
  environmentId: EnvironmentId,
  state: PortForwardingPolicyState,
): void {
  autoForwardingPolicies.set(environmentId, state);
}

export function setDiscoveredPortForwardingPorts(
  environmentId: EnvironmentId,
  ports: ReadonlySet<number>,
): void {
  discoveredPortsByEnvironment.set(environmentId, ports);
}

export function setPortForwardingSuppressed(
  environmentId: EnvironmentId,
  remotePort: number,
  suppressed: boolean,
): void {
  const current = getPortForwardingPolicyState(environmentId);
  const suppressedPorts = new Set(current.suppressedPorts);
  if (suppressed) suppressedPorts.add(remotePort);
  else suppressedPorts.delete(remotePort);
  setPortForwardingPolicyState(environmentId, { ...current, suppressedPorts });
}

export function setPortForwardingFailed(
  environmentId: EnvironmentId,
  remotePort: number,
  failed: boolean,
): void {
  const current = getPortForwardingPolicyState(environmentId);
  const failedPorts = new Set(current.failedPorts);
  if (failed) failedPorts.add(remotePort);
  else failedPorts.delete(remotePort);
  setPortForwardingPolicyState(environmentId, { ...current, failedPorts });
}
export function clearPortForwardingFailures(environmentId: EnvironmentId): void {
  const current = getPortForwardingPolicyState(environmentId);
  if (current.failedPorts.size === 0) return;
  setPortForwardingPolicyState(environmentId, {
    ...current,
    failedPorts: new Set<number>(),
  });
}

export function resetPortForwardingPolicyState(environmentId: EnvironmentId): void {
  autoForwardingPolicies.delete(environmentId);
  discoveredPortsByEnvironment.delete(environmentId);
}

function absorbDiscoveredPortsIntoBaseline(environmentId: EnvironmentId): void {
  const current = getPortForwardingPolicyState(environmentId);
  setPortForwardingPolicyState(environmentId, {
    baselineEstablished: true,
    baselinePorts: new Set(discoveredPortsByEnvironment.get(environmentId) ?? []),
    pendingPorts: new Set<number>(),
    suppressedPorts: current.suppressedPorts,
    failedPorts: new Set<number>(),
  });
}

const EMPTY_FORWARDS: ReadonlyArray<DesktopPortForward> = [];

const previewBridge = () =>
  typeof window === "undefined" ? undefined : window.desktopBridge?.preview;
/** Whether this runtime can use the desktop's port-forwarding RPCs. */
export function isPortForwardingAvailable(): boolean {
  return previewBridge() !== undefined;
}

/** Ports of other environments the desktop app forwards to this machine; empty elsewhere. */
const portForwardsAtom = Atom.make(
  Stream.callback<ReadonlyArray<DesktopPortForward>>((queue) =>
    Effect.gen(function* () {
      const bridge = previewBridge();
      if (!bridge) return yield* Effect.never;
      let changed = false;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          bridge.onPortForwards((forwards) => {
            changed = true;
            Queue.offerUnsafe(queue, forwards);
          }),
        ),
        (unsubscribe) => Effect.sync(unsubscribe),
      );
      const initial = yield* Effect.promise(() => bridge.listPortForwards());
      if (!changed) Queue.offerUnsafe(queue, initial);
      return yield* Effect.never;
    }),
  ),
  { initialValue: EMPTY_FORWARDS },
).pipe(Atom.keepAlive, Atom.withLabel("desktop:port-forwards"));

export function usePortForwards(): ReadonlyArray<DesktopPortForward> {
  return AsyncResult.getOrElse(useAtomValue(portForwardsAtom), () => EMPTY_FORWARDS);
}

/** Only the desktop app forwards, and only from environments whose tunnel it may use. */
export const canForwardPorts = (environment: {
  readonly entry: { readonly target: ConnectionTarget };
  readonly serverConfig: Parameters<typeof allowsPreviewTunnel>[0] | null;
}): boolean =>
  previewBridge() !== undefined &&
  tunnelsEnvironmentLoopback(environment.entry.target) &&
  environment.serverConfig !== null &&
  allowsPreviewTunnel(environment.serverConfig);

/**
 * Whether the environment runs on another machine. A saved route can still lead back to this
 * computer (its own Tailscale address, a relay), where a forward would only loop.
 */
export type ForwardLocality = "remote" | "local" | "pending" | "unknown";

class PortForwardLocalityError extends Schema.TaggedError<PortForwardLocalityError>()(
  "PortForwardLocalityError",
  { environmentId: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return m(msg("Could not tell whether this environment runs on this computer."));
  }
}

// A probe can fail while the environment is briefly unreachable (a reconnect race); retry it.
const LOCALITY_RETRY_SCHEDULE = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
);

const localityResultAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    // Each established connection probes anew, so a failed probe never outlives a reconnect.
    const connection = AsyncResult.getOrElse(
      get(environmentSession.transportSessionAtom(environmentId)),
      () => Option.none(),
    );
    const bridge = previewBridge();
    if (Option.isNone(connection) || bridge === undefined) return Effect.never;
    return Effect.tryPromise({
      try: () => bridge.sharesLoopback(environmentId),
      catch: (cause) => new PortForwardLocalityError({ environmentId, cause }),
    }).pipe(
      // oxlint-disable-next-line t3code/no-unbounded-retry -- locality probe rides out reconnect races; the atom is rebuilt per connection and disposed when idle
      Effect.retry(LOCALITY_RETRY_SCHEDULE),
      Effect.map((shares): ForwardLocality => (shares ? "local" : "remote")),
    );
  }).pipe(
    Atom.setIdleTTL(10 * 60_000),
    Atom.withLabel(`desktop:port-forward-locality-probe:${environmentId}`),
  ),
);

const localityAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ForwardLocality => {
    const result = get(localityResultAtom(environmentId));
    if (AsyncResult.isSuccess(result)) return result.value;
    return AsyncResult.isFailure(result) ? "unknown" : "pending";
  }).pipe(Atom.withLabel(`desktop:port-forward-locality:${environmentId}`)),
);

const NO_LOCALITY = Atom.make<ForwardLocality>("unknown").pipe(
  Atom.withLabel("desktop:port-forward-locality:none"),
);

/** Pass `null` for an environment the desktop doesn't tunnel to; that one never probes. */
export function useForwardLocality(environmentId: EnvironmentId | null): ForwardLocality {
  return useAtomValue(environmentId === null ? NO_LOCALITY : localityAtom(environmentId));
}

export const forwardLocalitiesAtom = environmentAtomList(
  "desktop:port-forward-localities",
  localityAtom,
);

export const findPortForward = (
  forwards: ReadonlyArray<DesktopPortForward>,
  environmentId: EnvironmentId,
  remotePort: number,
) =>
  forwards.find(
    (forward) => forward.environmentId === environmentId && forward.remotePort === remotePort,
  );

export function forwardPort(environmentId: EnvironmentId, remotePort: number) {
  const bridge = previewBridge();
  if (!bridge) return Promise.reject(new Error(m(msg("Port forwarding needs the desktop app."))));
  return bridge.forwardPort(environmentId, remotePort).catch((error: unknown) => {
    // Electron flattens main-process errors into "Error invoking remote method '…': Tag: text".
    const raw = error instanceof Error ? error.message : String(error);
    throw new Error(
      raw.includes("LoopbackTunnelSameMachineError")
        ? m(
            msg`This environment runs on this computer, so localhost:${{ port: remotePort }} already reaches it.`,
          )
        : raw.includes("LoopbackTunnelUnavailableError")
          ? m(msg("This environment can't be reached right now. Try again once it reconnects."))
          : raw.replace(/^Error invoking remote method '[^']*':\s*(\w+Error:\s*)?/u, ""),
      { cause: error },
    );
  });
}

export function stopPortForward(environmentId: EnvironmentId, remotePort: number) {
  return previewBridge()?.stopPortForward(environmentId, remotePort) ?? Promise.resolve();
}
export async function stopAllPortForwards(environmentId?: EnvironmentId): Promise<void> {
  const bridge = previewBridge();
  if (!bridge) return;
  const forwards = await bridge.listPortForwards();
  const affectedEnvironments = new Set<EnvironmentId>(
    environmentId === undefined ? autoForwardingPolicies.keys() : [environmentId],
  );
  const forwardsToStop = forwards.filter(
    (forward) => environmentId === undefined || forward.environmentId === environmentId,
  );
  for (const forward of forwardsToStop) affectedEnvironments.add(forward.environmentId);
  await Promise.all(
    forwardsToStop.map((forward) =>
      bridge.stopPortForward(forward.environmentId, forward.remotePort),
    ),
  );
  for (const affectedEnvironment of affectedEnvironments) {
    absorbDiscoveredPortsIntoBaseline(affectedEnvironment);
  }
}
/** `url` with its host and port moved to the forward's end on this machine. */
export function forwardedUrl(forward: DesktopPortForward, url?: string): string {
  const local = new URL(url ?? "http://localhost/");
  local.hostname = "localhost";
  local.port = String(forward.localPort);
  return local.toString();
}
