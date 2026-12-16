import type { ClientPortForwardExclusion, EnvironmentId } from "@t3tools/contracts";

export interface PortForwardingPolicyState {
  readonly baselineEstablished: boolean;
  readonly baselinePorts: ReadonlySet<number>;
  readonly pendingPorts: ReadonlySet<number>;
  readonly suppressedPorts: ReadonlySet<number>;
  readonly failedPorts: ReadonlySet<number>;
}

export function createInitialPortForwardingPolicyState(): PortForwardingPolicyState {
  return {
    baselineEstablished: false,
    baselinePorts: new Set<number>(),
    pendingPorts: new Set<number>(),
    suppressedPorts: new Set<number>(),
    failedPorts: new Set<number>(),
  };
}

export interface PortForwardingPlanInput {
  readonly state: PortForwardingPolicyState;
  readonly discoveredPorts: ReadonlySet<number>;
  readonly forwardedPorts: ReadonlySet<number>;
  readonly autoForwardedPorts: ReadonlySet<number>;
  readonly inFlightPorts: ReadonlySet<number>;
  readonly excludedPorts: ReadonlySet<number>;
  readonly autoForwardEnabled: boolean;
  readonly canForward: boolean;
  readonly autoForwardLimit: number;
  readonly scanChanged: boolean;
}

export interface PortForwardingPlan {
  readonly nextState: PortForwardingPolicyState;
  readonly startPorts: ReadonlyArray<number>;
  readonly stopPorts: ReadonlyArray<number>;
  readonly forgetPorts: ReadonlyArray<number>;
}

export function planPortForwarding(input: PortForwardingPlanInput): PortForwardingPlan {
  const baselinePorts = new Set(input.state.baselinePorts);
  const pendingPorts = new Set(input.state.pendingPorts);
  const suppressedPorts = new Set(input.state.suppressedPorts);
  const failedPorts = new Set(input.state.failedPorts);

  for (const port of baselinePorts) {
    if (!input.discoveredPorts.has(port)) baselinePorts.delete(port);
  }
  for (const port of pendingPorts) {
    if (!input.discoveredPorts.has(port)) pendingPorts.delete(port);
  }
  for (const port of failedPorts) {
    if (!input.discoveredPorts.has(port)) failedPorts.delete(port);
  }

  const stopPorts = [...input.autoForwardedPorts].filter(
    (port) =>
      input.forwardedPorts.has(port) &&
      !input.inFlightPorts.has(port) &&
      (!input.autoForwardEnabled ||
        !input.canForward ||
        input.excludedPorts.has(port) ||
        !input.discoveredPorts.has(port)),
  );
  const forgetPorts = [...input.autoForwardedPorts].filter(
    (port) => !input.forwardedPorts.has(port) && !input.inFlightPorts.has(port),
  );

  if (input.scanChanged && !input.state.baselineEstablished) {
    return {
      nextState: {
        baselineEstablished: true,
        baselinePorts: new Set(input.discoveredPorts),
        pendingPorts: new Set<number>(),
        suppressedPorts,
        failedPorts,
      },
      startPorts: [],
      stopPorts,
      forgetPorts,
    };
  }

  const paused = !input.autoForwardEnabled || !input.canForward;
  if (paused) {
    pendingPorts.clear();
    if (input.scanChanged) {
      for (const port of input.discoveredPorts) baselinePorts.add(port);
    }
    return {
      nextState: {
        baselineEstablished: input.state.baselineEstablished,
        baselinePorts,
        pendingPorts,
        suppressedPorts,
        failedPorts,
      },
      startPorts: [],
      stopPorts,
      forgetPorts,
    };
  }

  if (!input.scanChanged) {
    return {
      nextState: {
        baselineEstablished: input.state.baselineEstablished,
        baselinePorts,
        pendingPorts,
        suppressedPorts,
        failedPorts,
      },
      startPorts: [],
      stopPorts,
      forgetPorts,
    };
  }

  const activeCount = [...input.autoForwardedPorts].filter(
    (port) => input.forwardedPorts.has(port) || input.inFlightPorts.has(port),
  ).length;
  const inFlightCount = [...input.inFlightPorts].filter(
    (port) => !input.autoForwardedPorts.has(port) && !input.forwardedPorts.has(port),
  ).length;
  const capacity = Math.max(0, input.autoForwardLimit - activeCount - inFlightCount);
  const candidates: number[] = [];

  for (const port of input.discoveredPorts) {
    if (
      baselinePorts.has(port) ||
      suppressedPorts.has(port) ||
      input.excludedPorts.has(port) ||
      failedPorts.has(port) ||
      input.forwardedPorts.has(port) ||
      input.inFlightPorts.has(port)
    ) {
      continue;
    }
    if (pendingPorts.has(port)) candidates.push(port);
    pendingPorts.add(port);
  }

  const startPorts = candidates.sort((left, right) => left - right).slice(0, capacity);
  return {
    nextState: {
      baselineEstablished: input.state.baselineEstablished,
      baselinePorts,
      pendingPorts,
      suppressedPorts,
      failedPorts,
    },
    startPorts,
    stopPorts,
    forgetPorts,
  };
}

export function setPortForwardExclusionHidden(
  exclusions: ReadonlyArray<ClientPortForwardExclusion>,
  environmentId: EnvironmentId,
  remotePort: number,
  hidden: boolean,
): ReadonlyArray<ClientPortForwardExclusion> {
  const existing = exclusions.find(
    (exclusion) => exclusion.environmentId === environmentId && exclusion.remotePort === remotePort,
  );
  if (existing?.hidden === hidden) return exclusions;
  if (existing) {
    return exclusions.map((exclusion) =>
      exclusion.environmentId === environmentId && exclusion.remotePort === remotePort
        ? { ...exclusion, hidden }
        : exclusion,
    );
  }
  return hidden ? [...exclusions, { environmentId, remotePort, hidden: true }] : exclusions;
}

export function isPortForwardExclusionHidden(
  exclusions: ReadonlyArray<ClientPortForwardExclusion>,
  environmentId: EnvironmentId,
  remotePort: number,
): boolean {
  return exclusions.some(
    (exclusion) =>
      exclusion.environmentId === environmentId &&
      exclusion.remotePort === remotePort &&
      exclusion.hidden,
  );
}

export function isPortForwardExcluded(
  exclusions: ReadonlyArray<ClientPortForwardExclusion>,
  environmentId: EnvironmentId,
  remotePort: number,
): boolean {
  return exclusions.some(
    (exclusion) => exclusion.environmentId === environmentId && exclusion.remotePort === remotePort,
  );
}
