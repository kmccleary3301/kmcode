import type { EnvironmentId } from "@t3tools/contracts";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import {
  ensureClientSettingsHydrated,
  getClientSettings,
  updateClientSettings,
} from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  clearPortForwardingFailures,
  getPortForwardingPolicyState,
  setPortForwardingFailed,
  setPortForwardingSuppressed,
} from "./portForwards";
import {
  isPortForwardExcluded,
  isPortForwardExclusionHidden,
  setPortForwardExclusionHidden as updatePortForwardExclusions,
} from "./portForwardingPolicy";

export { isPortForwardingAvailable } from "./portForwards";

export const autoForwardingEnabledAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(environmentId !== PRIMARY_LOCAL_ENVIRONMENT_ID).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web-auto-forwarding-enabled:${environmentId}`),
  ),
);

export const autoForwardedPortsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<ReadonlySet<number>>(new Set<number>()).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web-auto-forwarded-ports:${environmentId}`),
  ),
);

export const autoForwardErrorsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<Readonly<Record<number, string>>>({}).pipe(
    Atom.keepAlive,
    Atom.withLabel(`web-auto-forward-errors:${environmentId}`),
  ),
);

export function setAutoForwardingEnabled(environmentId: EnvironmentId, enabled: boolean): void {
  appAtomRegistry.set(autoForwardingEnabledAtom(environmentId), enabled);
}

export function rememberAutoForwardedPort(environmentId: EnvironmentId, remotePort: number): void {
  const atom = autoForwardedPortsAtom(environmentId);
  const current = appAtomRegistry.get(atom);
  if (current.has(remotePort)) return;
  appAtomRegistry.set(atom, new Set(current).add(remotePort));
}

export function forgetAutoForwardedPort(environmentId: EnvironmentId, remotePort: number): void {
  const atom = autoForwardedPortsAtom(environmentId);
  const current = appAtomRegistry.get(atom);
  if (!current.has(remotePort)) return;
  const next = new Set(current);
  next.delete(remotePort);
  appAtomRegistry.set(atom, next);
}

export function clearAutoForwardedPorts(environmentId: EnvironmentId): void {
  const atom = autoForwardedPortsAtom(environmentId);
  if (appAtomRegistry.get(atom).size === 0) return;
  appAtomRegistry.set(atom, new Set<number>());
}

export function recordAutoForwardError(
  environmentId: EnvironmentId,
  remotePort: number,
  error: string,
): void {
  setPortForwardingFailed(environmentId, remotePort, true);
  const atom = autoForwardErrorsAtom(environmentId);
  const current = appAtomRegistry.get(atom);
  if (current[remotePort] === error) return;
  appAtomRegistry.set(atom, { ...current, [remotePort]: error });
}

export function clearAutoForwardError(environmentId: EnvironmentId, remotePort: number): void {
  setPortForwardingFailed(environmentId, remotePort, false);
  const atom = autoForwardErrorsAtom(environmentId);
  const current = appAtomRegistry.get(atom);
  if (!Object.hasOwn(current, remotePort)) return;
  const next = { ...current };
  delete next[remotePort];
  appAtomRegistry.set(atom, next);
}

export function clearAutoForwardErrors(environmentId: EnvironmentId): void {
  const atom = autoForwardErrorsAtom(environmentId);
  if (Object.keys(appAtomRegistry.get(atom)).length > 0) {
    appAtomRegistry.set(atom, {});
  }
  clearPortForwardingFailures(environmentId);
}

export function setPortForwardExclusionHidden(
  environmentId: EnvironmentId,
  remotePort: number,
  hidden: boolean,
): Promise<void> {
  const current = getClientSettings().portForwardExclusions;
  const alreadyHidden = isPortForwardExclusionHidden(current, environmentId, remotePort);
  if (alreadyHidden === hidden) {
    setPortForwardingSuppressed(
      environmentId,
      remotePort,
      isPortForwardExcluded(current, environmentId, remotePort),
    );
    if (hidden) clearAutoForwardError(environmentId, remotePort);
    return Promise.resolve();
  }
  const next = updatePortForwardExclusions(current, environmentId, remotePort, hidden);
  return updateClientSettings({ portForwardExclusions: next }).then(() => {
    setPortForwardingSuppressed(
      environmentId,
      remotePort,
      isPortForwardExcluded(next, environmentId, remotePort),
    );
    if (hidden) clearAutoForwardError(environmentId, remotePort);
  });
}
export async function suppressAutoForwardingPort(
  environmentId: EnvironmentId,
  remotePort: number,
): Promise<void> {
  await ensureClientSettingsHydrated();
  const current = getClientSettings().portForwardExclusions;
  const existing = current.find(
    (exclusion) => exclusion.environmentId === environmentId && exclusion.remotePort === remotePort,
  );
  const next = existing
    ? updatePortForwardExclusions(current, environmentId, remotePort, false)
    : [...current, { environmentId, remotePort, hidden: false }];
  const wasSuppressed = getPortForwardingPolicyState(environmentId).suppressedPorts.has(remotePort);
  setPortForwardingSuppressed(environmentId, remotePort, true);
  if (next === current) return;
  try {
    await updateClientSettings({ portForwardExclusions: next });
  } catch (cause) {
    setPortForwardingSuppressed(environmentId, remotePort, wasSuppressed);
    throw cause;
  }
}
