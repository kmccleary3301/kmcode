import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalOperateScope } from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { useEffect, useRef } from "react";

import { useDiscoveredPortsState } from "../../portDiscoveryState";
import {
  getClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  canForwardPorts,
  forwardPort,
  getPortForwardingPolicyState,
  resetPortForwardingPolicyState,
  setDiscoveredPortForwardingPorts,
  setPortForwardingPolicyState,
  stopPortForward,
  useForwardLocality,
  usePortForwards,
} from "../../state/portForwards";
import {
  autoForwardedPortsAtom,
  autoForwardingEnabledAtom,
  clearAutoForwardError,
  clearAutoForwardErrors,
  clearAutoForwardedPorts,
  forgetAutoForwardedPort,
  isPortForwardingAvailable,
  recordAutoForwardError,
  rememberAutoForwardedPort,
} from "../../state/portForwarding";
import { isPortForwardExcluded, planPortForwarding } from "../../state/portForwardingPolicy";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";

/** Keeps automatic forwards in sync with discovered servers across thread navigation. */
export function PortForwardingCoordinator() {
  const { environments, isReady } = useEnvironments();
  if (!isReady || !isPortForwardingAvailable()) return null;
  return (
    <>
      {environments.map((environment) => (
        <EnvironmentPortForwardingCoordinator
          key={environment.environmentId}
          environment={environment}
        />
      ))}
    </>
  );
}

function EnvironmentPortForwardingCoordinator({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const environmentId = environment.environmentId;
  const {
    dataUpdatedAt: discoveryDataUpdatedAt,
    isLoaded: discoveryIsLoaded,
    isPending: discoveryIsPending,
    refresh: refreshDiscovery,
    servers: discoveredServers,
  } = useDiscoveredPortsState(environmentId);
  const connected = environment.connection.phase === "connected";
  const hasOperateGrant = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const tunnelAvailable = canForwardPorts(environment);
  const locality = useForwardLocality(tunnelAvailable ? environmentId : null);
  const waitForLocality =
    connected &&
    hasOperateGrant &&
    tunnelAvailable &&
    (locality === "pending" || locality === "unknown");
  const canForward = connected && hasOperateGrant && tunnelAvailable && locality === "remote";
  const autoForwardEnabled = useAtomValue(autoForwardingEnabledAtom(environmentId));
  const autoForwardedPorts = useAtomValue(autoForwardedPortsAtom(environmentId));
  const forwards = usePortForwards();
  const exclusions = useClientSettings((settings) => settings.portForwardExclusions);
  const autoForwardLimit = useClientSettings((settings) => settings.portAutoForwardLimit);
  const settingsHydrated = useClientSettingsHydrated();
  const lastScannedAt = useRef<number | null>(null);
  const currentPortsRef = useRef<ReadonlySet<number>>(new Set<number>());
  const canForwardRef = useRef(false);
  const inFlightPorts = useRef(new Set<number>());
  const stoppingPorts = useRef(new Set<number>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls connected environments so new and stopped servers are discovered.
  useEffect(() => {
    if (!connected || !hasOperateGrant || !tunnelAvailable) return;
    const timer = window.setInterval(() => {
      if (!discoveryIsPending) refreshDiscovery();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [connected, discoveryIsPending, refreshDiscovery, hasOperateGrant, tunnelAvailable]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps external preview forwards aligned with discovery and connection state.
  useEffect(() => {
    canForwardRef.current = canForward && settingsHydrated;
    if (!connected) {
      if (lastScannedAt.current !== null) {
        lastScannedAt.current = null;
        currentPortsRef.current = new Set<number>();
        resetPortForwardingPolicyState(environmentId);
        clearAutoForwardedPorts(environmentId);
        clearAutoForwardErrors(environmentId);
      }
      return;
    }
    if (!discoveryIsLoaded || !settingsHydrated || waitForLocality) return;

    const currentPorts = new Set(
      discoveredServers
        .filter((server) => isLoopbackHost(server.host))
        .map((server) => server.port),
    );
    currentPortsRef.current = currentPorts;
    setDiscoveredPortForwardingPorts(environmentId, currentPorts);
    const scanChanged = discoveryDataUpdatedAt !== lastScannedAt.current;
    if (scanChanged) lastScannedAt.current = discoveryDataUpdatedAt;

    const state = getPortForwardingPolicyState(environmentId);
    const forwardedPorts = new Set(
      forwards
        .filter((forward) => forward.environmentId === environmentId)
        .map((forward) => forward.remotePort),
    );
    const excludedPorts = new Set(
      exclusions
        .filter((exclusion) => exclusion.environmentId === environmentId)
        .map((exclusion) => exclusion.remotePort),
    );
    const plan = planPortForwarding({
      state,
      discoveredPorts: currentPorts,
      forwardedPorts,
      autoForwardedPorts,
      inFlightPorts: inFlightPorts.current,
      excludedPorts,
      autoForwardEnabled,
      canForward,
      autoForwardLimit,
      scanChanged,
    });
    setPortForwardingPolicyState(environmentId, plan.nextState);

    for (const port of state.failedPorts) {
      if (!currentPorts.has(port)) clearAutoForwardError(environmentId, port);
    }
    for (const port of plan.forgetPorts) {
      forgetAutoForwardedPort(environmentId, port);
      clearAutoForwardError(environmentId, port);
    }
    for (const port of plan.stopPorts) {
      if (stoppingPorts.current.has(port)) continue;
      stoppingPorts.current.add(port);
      void stopPortForward(environmentId, port)
        .then(() => {
          forgetAutoForwardedPort(environmentId, port);
          clearAutoForwardError(environmentId, port);
        })
        .catch((cause: unknown) => {
          recordAutoForwardError(
            environmentId,
            port,
            cause instanceof Error ? cause.message : String(cause),
          );
        })
        .then(() => stoppingPorts.current.delete(port));
    }
    for (const port of plan.startPorts) {
      inFlightPorts.current.add(port);
      clearAutoForwardError(environmentId, port);
      void forwardPort(environmentId, port)
        .then(() => {
          const stillEligible =
            canForwardRef.current &&
            currentPortsRef.current.has(port) &&
            appAtomRegistry.get(autoForwardingEnabledAtom(environmentId)) &&
            !isPortForwardExcluded(getClientSettings().portForwardExclusions, environmentId, port);
          if (!stillEligible) {
            return stopPortForward(environmentId, port).then(
              () => {
                clearAutoForwardError(environmentId, port);
              },
              (cause: unknown) => {
                rememberAutoForwardedPort(environmentId, port);
                recordAutoForwardError(
                  environmentId,
                  port,
                  cause instanceof Error ? cause.message : String(cause),
                );
              },
            );
          }
          rememberAutoForwardedPort(environmentId, port);
          clearAutoForwardError(environmentId, port);
          return Promise.resolve();
        })
        .catch((cause: unknown) => {
          recordAutoForwardError(
            environmentId,
            port,
            cause instanceof Error ? cause.message : String(cause),
          );
        })
        .then(() => inFlightPorts.current.delete(port));
    }
  }, [
    autoForwardEnabled,
    autoForwardLimit,
    autoForwardedPorts,
    canForward,
    connected,
    discoveryDataUpdatedAt,
    discoveryIsLoaded,
    discoveredServers,
    environmentId,
    exclusions,
    forwards,
    settingsHydrated,
    waitForLocality,
  ]);

  return null;
}
