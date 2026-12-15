import { expect, it } from "@effect/vitest";
import type { ModelCapabilities } from "@t3tools/contracts";

import { piModelCapabilities } from "./modelCapabilities.ts";

function thinkingChoices(capabilities: ModelCapabilities) {
  const thinking = capabilities.optionDescriptors?.find(
    (descriptor) => descriptor.id === "thinking",
  );
  if (thinking?.type !== "select") return undefined;
  return thinking.options.map((option) => [option.id, option.isDefault === true]);
}

it("offers OMP's baked effort ladder, including Extra High and Max", () => {
  // OMP's claude-opus-5-5 catalog entry: no Minimal, no thinkingLevelMap.
  const capabilities = piModelCapabilities(
    {
      reasoning: true,
      thinking: { mode: "anthropic-adaptive", efforts: ["low", "medium", "high", "xhigh", "max"] },
    },
    "medium",
    "omp",
  );
  expect(thinkingChoices(capabilities)).toEqual([
    ["off", false],
    ["low", false],
    ["medium", true],
    ["high", false],
    ["xhigh", false],
    ["max", false],
  ]);
});

it("clamps OMP's default down across a gap in the ladder, as OMP does", () => {
  const capabilities = piModelCapabilities(
    { reasoning: true, thinking: { mode: "effort", efforts: ["low", "high", "max"] } },
    "medium",
    "omp",
  );
  expect(thinkingChoices(capabilities)).toEqual([
    ["off", false],
    ["low", true],
    ["high", false],
    ["max", false],
  ]);
});

it("gives an OMP reasoning model without an effort ladder no thinking selector", () => {
  const capabilities = piModelCapabilities({ reasoning: true }, "medium", "omp");
  expect(thinkingChoices(capabilities)).toBeUndefined();
});
