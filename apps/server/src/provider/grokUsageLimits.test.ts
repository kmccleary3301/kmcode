import { assert, describe, it } from "@effect/vitest";

import { grokUsageResponseToLimits } from "./grokUsageLimits.ts";

describe("Grok usage limits", () => {
  it("maps the current credit period and clamps its usage percentage", () => {
    const limits = grokUsageResponseToLimits(
      {
        config: {
          creditUsagePercent: 125,
          currentPeriod: {
            type: "USAGE_PERIOD_TYPE_WEEKLY",
            end: "2025-06-01T00:00:00.000Z",
          },
        },
      },
      "2025-05-25T00:00:00.000Z",
    );

    assert.deepEqual(limits.windows, [
      {
        id: "subscription",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 100,
        resetsAt: "2025-06-01T00:00:00.000Z",
      },
    ]);
  });

  it("returns no fabricated usage window when xAI omits the percentage", () => {
    const limits = grokUsageResponseToLimits({}, "2025-05-25T00:00:00.000Z");
    assert.deepEqual(limits.windows, []);
  });
});
