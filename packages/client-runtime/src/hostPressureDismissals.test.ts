import { CALM_HOST_PRESSURE, EnvironmentId, type HostPressure } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  hideHostPressure,
  shownHostPressureKinds,
  type HostPressureDismissals,
  type HostPressureTarget,
} from "./hostPressureDismissals.ts";
const environmentId = Schema.decodeUnknownSync(EnvironmentId)("environment-1");

const makeTarget = (since: number): HostPressureTarget => ({
  environmentId,
  pressure: {
    ...CALM_HOST_PRESSURE,
    memory: "severe",
    severeSince: { memory: since },
  } satisfies HostPressure,
});

describe("host pressure dismissals", () => {
  it("hides only the current severe episode until pressure clears", () => {
    const first = makeTarget(100);
    const hidden = hideHostPressure([], [{ ...first, kinds: ["memory"] }], "untilClear", 200);

    expect(shownHostPressureKinds(hidden, first, 300)).toEqual([]);
    expect(shownHostPressureKinds(hidden, makeTarget(400), 500)).toEqual(["memory"]);
  });

  it("expires a timed hide and replaces prior dismissals for the same kind", () => {
    const target = makeTarget(100);
    const hidden = hideHostPressure([], [{ ...target, kinds: ["memory"] }], "hour", 200);
    const replaced = hideHostPressure(hidden, [{ ...target, kinds: ["memory"] }], "hour", 300);

    expect(replaced).toHaveLength(1);
    expect(shownHostPressureKinds(replaced, target, 3_600_299)).toEqual([]);
    expect(shownHostPressureKinds(replaced, target, 3_600_300)).toEqual(["memory"]);
  });

  it("shows every severe kind when there is no matching dismissal", () => {
    const target: HostPressureTarget = {
      environmentId,
      pressure: {
        ...CALM_HOST_PRESSURE,
        cpu: "severe",
        disk: "severe",
        severeSince: { cpu: 100, disk: 100 },
      },
    };
    const dismissals: HostPressureDismissals = [];
    expect(shownHostPressureKinds(dismissals, target, 200)).toEqual(["disk", "cpu"]);
  });
});
