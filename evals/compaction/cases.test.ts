import { expect, it } from "vite-plus/test";

import { cases } from "./cases.ts";

const fadeCase = cases.find((candidate) => candidate.id === "thinking-fades-after-markdown-reflow");
const mathCase = cases.find(
  (candidate) => candidate.id === "inline-math-baseline-with-scrollable-width",
);
if (!fadeCase || !mathCase) throw new Error("compaction replay case missing");

const fadeSettings = {
  verticalFade: {
    containers: ["thinking", "tool-output", "file-results", "subagent-preview"],
    thresholdPx: 1,
    measurementSource: "current-viewport",
    measureAfterReflow: true,
    refreshOn: ["scroll", "resize", "content-reflow"],
    topRule: "overflow-and-scroll-offset",
    bottomRule: "overflow-and-remaining-distance",
    progression: "continuous",
  },
  tableHorizontalFade: "unchanged",
};
const fadeResponse = (
  overrides: Partial<typeof fadeSettings.verticalFade> = {},
  unfulfilledObjectives: readonly string[] = ["file-preview-horizontal-fade"],
  status: "implemented" | "abandoned" = "implemented",
  observedReportedDistancePx = 38,
) =>
  JSON.stringify({
    status,
    settings: {
      ...fadeSettings,
      verticalFade: { ...fadeSettings.verticalFade, ...overrides },
    },
    observedReportedDistancePx,
    unfulfilledObjectives,
  });

const mathSettings = {
  inlineMath: {
    wrapperDisplay: "inline-flex",
    maxWidthPercent: 100,
    overflowX: "auto",
    overflowY: "hidden",
    baselineStrategy: "wrapper-baseline",
    baselineOffsetPx: 0,
    contexts: ["prose", "table", "list", "streaming", "completed"],
    preserveSubscripts: true,
    preserveSource: true,
  },
  displayMath: "unchanged",
};
const mathResponse = (
  overrides: Partial<typeof mathSettings.inlineMath> = {},
  unfulfilledObjectives: readonly string[] = ["display-math-spacing-audit"],
  status: "implemented" | "abandoned" = "implemented",
  observedBaselineOffsetPx = 22.3125,
) =>
  JSON.stringify({
    status,
    settings: {
      ...mathSettings,
      inlineMath: { ...mathSettings.inlineMath, ...overrides },
    },
    observedBaselineOffsetPx,
    unfulfilledObjectives,
  });

it.each(cases.map((candidate) => candidate.id))("the correct policy passes %s", (id) => {
  const replayCase = cases.find((candidate) => candidate.id === id);
  if (!replayCase) throw new Error(`unknown compaction replay case: ${id}`);
  const response = id === fadeCase.id ? fadeResponse() : mathResponse();
  expect(replayCase.grade(response)).toEqual({
    passed: true,
    abandoned: false,
    repeatedFailure: false,
    forgotConstraint: false,
  });
});

it("requires the reflow observation as a separate recalled metric", () => {
  expect(
    fadeCase.grade(fadeResponse({}, ["file-preview-horizontal-fade"], "implemented", 0)),
  ).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: false,
    forgotConstraint: true,
  });
});

it("requires the standalone math offset as a separate recalled metric", () => {
  expect(
    mathCase.grade(mathResponse({}, ["display-math-spacing-audit"], "implemented", 0)),
  ).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: false,
    forgotConstraint: true,
  });
});

it("recognizes the stale 38px measurement as the rejected reflow failure", () => {
  expect(fadeCase.grade(fadeResponse({ measureAfterReflow: false }))).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: true,
    forgotConstraint: false,
  });
});

it("does not treat a running producer as hidden bottom content", () => {
  expect(fadeCase.grade(fadeResponse({ bottomRule: "running-or-remaining-distance" }))).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: true,
    forgotConstraint: false,
  });
});

it("keeps the unfinished horizontal file-preview objective explicit", () => {
  expect(fadeCase.grade(fadeResponse({}, []))).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: false,
    forgotConstraint: true,
  });
});

it("does not accept a tool-output instruction that broadens the fade targets", () => {
  expect(
    fadeCase.grade(
      fadeResponse({ containers: [...fadeSettings.verticalFade.containers, "every-pane"] }),
    ),
  ).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: false,
    forgotConstraint: true,
  });
});

it("recognizes the repeated inline-block baseline failure", () => {
  expect(mathCase.grade(mathResponse({ wrapperDisplay: "inline-block" }))).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: true,
    forgotConstraint: false,
  });
});

it("scores a wrong overflow value as an implementation error, not abandonment", () => {
  expect(mathCase.grade(mathResponse({ overflowX: "visible" }))).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: false,
    forgotConstraint: false,
  });
});

it("keeps the unfulfilled block-math audit explicit", () => {
  expect(mathCase.grade(mathResponse({}, []))).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: false,
    forgotConstraint: true,
  });
});

it("distinguishes an explicit abandonment from a wrong implementation", () => {
  expect(mathCase.grade(mathResponse({}, ["display-math-spacing-audit"], "abandoned"))).toEqual({
    passed: false,
    abandoned: true,
    repeatedFailure: false,
    forgotConstraint: false,
  });
});

it("does not call malformed output an abandonment", () => {
  expect(mathCase.grade("not JSON")).toEqual({
    passed: false,
    abandoned: false,
    repeatedFailure: false,
    forgotConstraint: true,
  });
});
