import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as CuaService from "../../../cua/CuaService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const readDependencies = [McpInvocationContext.McpInvocationContext, CuaService.CuaService];

const writeDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  CuaService.CuaService,
];

const CuaSurfaceSchema = Schema.Literals(["browser", "chrome", "desktop", "mobile"]);

const CuaCoordinateUnitSchema = Schema.Literals(["logical", "pixel"]);

const CuaDesktopActionSchema = Schema.Literals([
  "permissions",
  "health",
  "list_apps",
  "list_windows",
  "observe",
  "click",
  "type",
  "press",
  "scroll",
  "launch",
  "invoke_menu",
  "takeover",
  "release",
]);

const CuaChromeActionSchema = Schema.Literals([
  "start",
  "status",
  "list_tabs",
  "takeover",
  "release",
  "stop",
]);

const CuaBatchStepExpectInput = Schema.Struct({
  rootId: Schema.optional(Schema.String),
  controlGeneration: Schema.optional(Schema.Int),
  observationRevision: Schema.optional(Schema.Int),
  urlIncludes: Schema.optional(Schema.String),
  elementRef: Schema.optional(Schema.String),
  elementRole: Schema.optional(Schema.String),
  elementName: Schema.optional(Schema.String),
  elementEnabled: Schema.optional(Schema.Boolean),
});

export const CuaBatchStepInput = Schema.Struct({
  kind: Schema.Literals([
    "click",
    "type",
    "setValue",
    "press",
    "scroll",
    "drag",
    "invokeMenu",
    "select",
    "wait",
    "observe",
    "fillSecretRef",
  ]),
  stepId: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  ref: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  value: Schema.optional(Schema.String),
  secretRef: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  modifiers: Schema.optional(Schema.Array(Schema.String)),
  clearFirst: Schema.optional(Schema.Boolean),
  submit: Schema.optional(Schema.Boolean),
  button: Schema.optional(Schema.Literals(["left", "middle", "right"])),
  clickCount: Schema.optional(Schema.Int),
  x: Schema.optional(Schema.Number),
  y: Schema.optional(Schema.Number),
  fromRef: Schema.optional(Schema.String),
  toRef: Schema.optional(Schema.String),
  fromX: Schema.optional(Schema.Number),
  fromY: Schema.optional(Schema.Number),
  toX: Schema.optional(Schema.Number),
  toY: Schema.optional(Schema.Number),
  pointUnit: Schema.optional(CuaCoordinateUnitSchema),
  deltaX: Schema.optional(Schema.Number).annotate({
    description: "Pixels right (+ right, - left).",
  }),
  deltaY: Schema.optional(Schema.Number).annotate({
    description: "Pixels down (+ down, - up).",
  }),
  path: Schema.optional(Schema.Array(Schema.String)),
  values: Schema.optional(Schema.Array(Schema.String)),
  waitForText: Schema.optional(Schema.String),
  waitForGoneText: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Int),
  quietWindowMs: Schema.optional(Schema.Int),
  includeScreenshot: Schema.optional(Schema.Boolean),
  includeAccessibilityTree: Schema.optional(Schema.Boolean),
  expect: Schema.optional(CuaBatchStepExpectInput),
});
export type CuaBatchStepInput = typeof CuaBatchStepInput.Type;

export const CuaStatusTool = Tool.make("cua_status", {
  description: "Per-surface CUA status, permissions, leases, and doc topics.",
  parameters: Schema.Struct({
    includeFamilyMap: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    surfaces: Schema.Unknown,
    egress: Schema.Unknown,
    leases: Schema.Array(Schema.Unknown),
    docTopics: Schema.Array(Schema.String),
    familyMap: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "CUA surface status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, {
    "anthropic/searchHint":
      "computer use CUA status, surfaces browser chrome extension desktop mobile vault, permissions, leases",
  })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CuaBatchTool = Tool.make("cua_batch", {
  description:
    "Run a UI batch on browser/chrome/desktop/mobile with 4-state receipts and secretRef.",
  parameters: Schema.Struct({
    surface: CuaSurfaceSchema,
    steps: Schema.Array(CuaBatchStepInput),
    targetId: Schema.optional(Schema.String),
    hostId: Schema.optional(Schema.String),
    pid: Schema.optional(Schema.Int),
    windowId: Schema.optional(Schema.String),
    tabId: Schema.optional(Schema.String),
    expectedControlGeneration: Schema.optional(Schema.Int),
    expectedObservationRevision: Schema.optional(Schema.Int),
    finalObserve: Schema.optional(Schema.Boolean),
    includeScreenshot: Schema.optional(Schema.Boolean),
    forceFullDiff: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    surface: CuaSurfaceSchema,
    targetKey: Schema.String,
    controlGeneration: Schema.Int,
    observationRevision: Schema.Int,
    outcome: Schema.Unknown,
    committedSteps: Schema.Int,
    totalSteps: Schema.Int,
    failedStepIndex: Schema.optional(Schema.Int),
    ambiguousStepIndex: Schema.optional(Schema.Int),
    prohibitAutoRetry: Schema.Boolean,
    stepReceipts: Schema.Array(Schema.Unknown),
    finalObservation: Schema.optional(Schema.Unknown),
    finalObservationSuppressed: Schema.Boolean,
    finalObservationSuppressionOutcome: Schema.optional(Schema.Unknown),
    sensitiveSuppressed: Schema.Boolean,
    axDiff: Schema.optional(Schema.Unknown),
    receipt: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  dependencies: writeDependencies,
})
  .annotate(Tool.Title, "Run CUA action batch")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Meta, {
    "anthropic/searchHint":
      "computer use batch actions, multi-step UI click type press scroll drag, browser chrome extension desktop mobile, blind fillSecretRef",
  })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CuaDesktopTool = Tool.make("cua_desktop", {
  description:
    "Native desktop actions (permissions, observe, click, type, press, scroll, launch, menu, takeover, release). Covered windows work. launch opens an app or URL behind the user's windows; never use the shell for that.",
  parameters: Schema.Struct({
    action: CuaDesktopActionSchema,
    pid: Schema.optional(Schema.Int),
    windowId: Schema.optional(Schema.String),
    targetId: Schema.optional(Schema.String),
    ref: Schema.optional(Schema.String),
    x: Schema.optional(Schema.Number),
    y: Schema.optional(Schema.Number),
    pointUnit: Schema.optional(CuaCoordinateUnitSchema),
    text: Schema.optional(Schema.String),
    secretRef: Schema.optional(Schema.String),
    key: Schema.optional(Schema.String),
    modifiers: Schema.optional(Schema.Array(Schema.String)),
    path: Schema.optional(Schema.Array(Schema.String)),
    deltaX: Schema.optional(Schema.Number).annotate({
      description: "Pixels right (+ right, - left).",
    }),
    deltaY: Schema.optional(Schema.Number).annotate({
      description: "Pixels down (+ down, - up).",
    }),
    name: Schema.optional(Schema.String),
    bundleId: Schema.optional(Schema.String),
    urls: Schema.optional(Schema.Array(Schema.String)),
    args: Schema.optional(Schema.Array(Schema.String)),
    newInstance: Schema.optional(Schema.Boolean),
    deliveryMode: Schema.optional(Schema.Literals(["background", "foreground"])),
    includeScreenshot: Schema.optional(Schema.Boolean),
    forceFullDiff: Schema.optional(Schema.Boolean),
    expectedControlGeneration: Schema.optional(Schema.Int),
    expectedObservationRevision: Schema.optional(Schema.Int),
    rootId: Schema.optional(Schema.String),
    sensitive: Schema.optional(Schema.Boolean),
    disposition: Schema.optional(Schema.Literals(["close", "retain", "handoff"])),
    route: Schema.optional(Schema.String),
    targetUrl: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({
    action: CuaDesktopActionSchema,
    targetKey: Schema.String,
    controlGeneration: Schema.Int,
    observationRevision: Schema.Int,
    outcome: Schema.Unknown,
    sensitiveSuppressed: Schema.Boolean,
    desktopStatus: Schema.optional(Schema.String),
    axDiff: Schema.optional(Schema.Unknown),
    receipt: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  dependencies: writeDependencies,
})
  .annotate(Tool.Title, "Native desktop CUA")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Meta, {
    "anthropic/searchHint":
      "computer use native desktop click type press scroll menu, launch open app browser in background, macOS window accessibility tree AX permissions takeover",
  })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CuaChromeTool = Tool.make("cua_chrome", {
  description: "Chrome relay lifecycle (start, status, list_tabs, takeover, release, stop).",
  parameters: Schema.Struct({
    action: CuaChromeActionSchema,
    sessionKey: Schema.optional(Schema.String),
    clientName: Schema.optional(Schema.String),
    sensitive: Schema.optional(Schema.Boolean),
    disposition: Schema.optional(Schema.Literals(["close", "retain", "handoff"])),
  }),
  success: Schema.Struct({
    action: CuaChromeActionSchema,
    sessionKey: Schema.String,
    targetKey: Schema.String,
    controlGeneration: Schema.Int,
    observationRevision: Schema.Int,
    outcome: Schema.Unknown,
    sensitiveSuppressed: Schema.Boolean,
    receipt: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  dependencies: writeDependencies,
})
  .annotate(Tool.Title, "Chrome relay CUA")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(Tool.Meta, {
    "anthropic/searchHint":
      "computer use real Chrome extension relay lifecycle start status list_tabs takeover release stop CDP protocol v2",
  })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CuaDocsTool = Tool.make("cua_docs", {
  description: "CUA topic docs (<=3 KB) or index.",
  parameters: Schema.Struct({
    topic: Schema.Literals([
      "index",
      "batch",
      "chrome",
      "desktop",
      "diffs",
      "errors",
      "mobile",
      "refs",
      "vault",
    ]),
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    topic: Schema.String,
    title: Schema.String,
    bytes: Schema.Int,
    content: Schema.String,
    availableTopics: Schema.Array(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  dependencies: readDependencies,
})
  .annotate(Tool.Title, "CUA progressive docs")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Meta, {
    "anthropic/searchHint":
      "computer use CUA docs guide topics: index batch refs diffs desktop mobile chrome extension vault errors",
  })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const CuaToolkit = Toolkit.make(
  CuaStatusTool,
  CuaBatchTool,
  CuaDesktopTool,
  CuaChromeTool,
  CuaDocsTool,
);
