import { assert, describe, it } from "@effect/vitest";

import { BUILT_IN_DRIVERS } from "../builtInDrivers.ts";
import { GrokDriver } from "./GrokDriver.ts";

describe("GrokDriver", () => {
  it("registers Grok as a built-in provider with editable defaults", () => {
    assert.isTrue(BUILT_IN_DRIVERS.some((driver) => driver.driverKind === GrokDriver.driverKind));
    assert.deepEqual(GrokDriver.defaultConfig(), {
      enabled: false,
      binaryPath: "grok",
      customModels: [],
    });
  });
});
