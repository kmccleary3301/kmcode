export {
  CSS_PSEUDO_STATES,
  inspectCssRules,
  type CssDeclarationInfo,
  type CssInheritedRulesInfo,
  type CssPseudoElementInfo,
  type CssPseudoState,
  type CssRuleInfo,
  type CssRulesResult,
  type InspectCssRulesOptions,
} from "./cssRules.ts";

export {
  STYLE_PRESETS,
  diffLayout,
  diffLayoutSnapshots,
  diffStyle,
  diffStyleSnapshots,
  resolveStyleProperties,
  snapshotLayout,
  snapshotStyle,
  type CapturedTarget,
  type LayoutDiffOptions,
  type LayoutDiffResult,
  type LayoutMetrics,
  type LayoutSnapshot,
  type LayoutSnapshotOptions,
  type SnapshotDiffEntry,
  type StyleDiffOptions,
  type StyleDiffResult,
  type StylePreset,
  type StyleSnapshot,
  type StyleSnapshotOptions,
} from "./style.ts";

export {
  UNTRUSTED_MARKDOWN_NOTE,
  computeDynamicFence,
  extractMarkdown,
  formatPaginatedMarkdown,
  type ExtractMarkdownOptions,
  type MarkdownExtraction,
  type MarkdownLinkMode,
  type MarkdownResult,
} from "./markdown.ts";

export {
  captureAriaSnapshot,
  captureDomSnapshot,
  createUnifiedPatch,
  diffAriaSnapshot,
  diffDomSnapshot,
  diffTextBaseline,
  normalizeDomHtml,
  normalizeSnapshotText,
  type AriaDiffOptions,
  type AriaDiffResult,
  type AriaSnapshotOptions,
  type DomDiffOptions,
  type DomDiffResult,
  type DomSnapshotOptions,
  type TextDiffOptions,
  type TextDiffResult,
  type UnifiedDiffOptions,
} from "./diff.ts";

export {
  captureAndDiffScreenshot,
  decodePng,
  diffScreenshots,
  encodePng,
  type CaptureScreenshotDiffOptions,
  type CaptureScreenshotDiffResult,
  type RgbaImage,
  type ScreenshotDiffOptions,
  type ScreenshotDiffResult,
} from "./screenshotDiff.ts";

export {
  collectLongTasks,
  type CollectLongTasksOptions,
  type LongTaskAttribution,
  type LongTaskEntry,
  type LongTasksResult,
} from "./perf.ts";

export {
  parseScenario,
  parseScenarioArgs,
  runScenario,
  type ParsedScenario,
  type RunScenarioOptions,
  type ScenarioArtifact,
  type ScenarioResult,
  type ScenarioSnapshotRecord,
  type ScenarioStepResult,
} from "./scenario.ts";

export {
  PageErrorTracker,
  compactDiagnosticLine,
  formatNewErrorsMarkdown,
  navigateWithLoadState,
  waitForCondition,
  type DrainedPageErrors,
  type FailedRequestEntry,
  type NavigateWithLoadStateOptions,
  type NavigationWaitUntil,
  type PageErrorTrackerOptions,
  type PageLoadState,
  type WaitForConditionOptions,
  type WaitForConditionResult,
} from "./errorTracker.ts";

export {
  assertChromiumPage,
  isLocator,
  requireTargetLocator,
  resolveTargetLocator,
  type ResolvedTarget,
  type TargetDescriptor,
  type TargetInput,
} from "./target.ts";
