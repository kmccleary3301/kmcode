import { describe, expect, it } from "vite-plus/test";

import { EnvironmentId } from "@t3tools/contracts";
import {
  createInitialPortForwardingPolicyState,
  isPortForwardExcluded,
  planPortForwarding,
  setPortForwardExclusionHidden,
} from "./portForwardingPolicy";
import type { PortForwardingPlanInput } from "./portForwardingPolicy";

function input(overrides: Partial<PortForwardingPlanInput> = {}): PortForwardingPlanInput {
  return {
    state: createInitialPortForwardingPolicyState(),
    discoveredPorts: new Set<number>(),
    forwardedPorts: new Set<number>(),
    autoForwardedPorts: new Set<number>(),
    inFlightPorts: new Set<number>(),
    excludedPorts: new Set<number>(),
    autoForwardEnabled: true,
    canForward: true,
    autoForwardLimit: 100,
    scanChanged: true,
    ...overrides,
  };
}

describe("port forwarding policy", () => {
  it("baselines existing ports and requires two scans to forward a new listener", () => {
    const baseline = planPortForwarding(input({ discoveredPorts: new Set([3000]) }));
    expect(baseline.startPorts).toEqual([]);

    const pending = planPortForwarding(
      input({
        state: baseline.nextState,
        discoveredPorts: new Set([3000, 5173]),
      }),
    );
    expect(pending.startPorts).toEqual([]);

    const started = planPortForwarding(
      input({
        state: pending.nextState,
        discoveredPorts: new Set([3000, 5173]),
      }),
    );
    expect(started.startPorts).toEqual([5173]);
  });

  it("does not advance discovery state until another listener scan completes", () => {
    const baseline = planPortForwarding(input());
    const pending = planPortForwarding(
      input({
        state: baseline.nextState,
        discoveredPorts: new Set([5173]),
      }),
    );

    expect(
      planPortForwarding(
        input({
          state: pending.nextState,
          discoveredPorts: new Set([5173]),
          scanChanged: false,
        }),
      ).startPorts,
    ).toEqual([]);
    expect(
      planPortForwarding(
        input({
          state: pending.nextState,
          discoveredPorts: new Set([5173]),
        }),
      ).startPorts,
    ).toEqual([5173]);
  });

  it("respects exclusions and the per-environment auto-forward limit", () => {
    const baseline = planPortForwarding(input());
    const pending = planPortForwarding(
      input({
        state: baseline.nextState,
        discoveredPorts: new Set([4173, 5173]),
      }),
    );
    const started = planPortForwarding(
      input({
        state: pending.nextState,
        discoveredPorts: new Set([4173, 5173]),
        excludedPorts: new Set([4173]),
        autoForwardLimit: 1,
      }),
    );

    expect(started.startPorts).toEqual([5173]);
  });

  it("stops vanished auto-forwards without stopping manual forwards", () => {
    const plan = planPortForwarding(
      input({
        state: {
          ...createInitialPortForwardingPolicyState(),
          baselineEstablished: true,
        },
        discoveredPorts: new Set([4000]),
        forwardedPorts: new Set([3000, 4000, 5000]),
        autoForwardedPorts: new Set([3000, 4000]),
      }),
    );

    expect(plan.stopPorts).toEqual([3000]);
  });

  it("stops tracked auto-forwards when forwarding is disabled or excluded", () => {
    const state = {
      ...createInitialPortForwardingPolicyState(),
      baselineEstablished: true,
    };
    const disabled = planPortForwarding(
      input({
        state,
        discoveredPorts: new Set([3000]),
        forwardedPorts: new Set([3000]),
        autoForwardedPorts: new Set([3000]),
        autoForwardEnabled: false,
        scanChanged: false,
      }),
    );
    const excluded = planPortForwarding(
      input({
        state,
        discoveredPorts: new Set([3000]),
        forwardedPorts: new Set([3000]),
        autoForwardedPorts: new Set([3000]),
        excludedPorts: new Set([3000]),
        scanChanged: false,
      }),
    );

    expect(disabled.stopPorts).toEqual([3000]);
    expect(excluded.stopPorts).toEqual([3000]);
  });

  it("does not restart a user-stopped or previously failed port", () => {
    const state = {
      ...createInitialPortForwardingPolicyState(),
      baselineEstablished: true,
      pendingPorts: new Set([5173]),
      suppressedPorts: new Set([5173]),
      failedPorts: new Set([3000]),
    };

    expect(
      planPortForwarding(
        input({
          state,
          discoveredPorts: new Set([3000, 5173]),
        }),
      ).startPorts,
    ).toEqual([]);
  });
});
describe("port-forward exclusions", () => {
  it("keeps visible suppression entries excluded from automatic forwarding", () => {
    const environmentId = EnvironmentId.make("env-1");
    const visible = [{ environmentId, remotePort: 5173, hidden: false }];

    expect(isPortForwardExcluded(visible, environmentId, 5173)).toBe(true);
    expect(setPortForwardExclusionHidden(visible, environmentId, 5173, false)).toBe(visible);
    expect(setPortForwardExclusionHidden(visible, environmentId, 5173, true)).toEqual([
      { environmentId, remotePort: 5173, hidden: true },
    ]);
    expect(
      setPortForwardExclusionHidden(
        [{ environmentId, remotePort: 5173, hidden: true }],
        environmentId,
        5173,
        false,
      ),
    ).toEqual(visible);
  });
});
