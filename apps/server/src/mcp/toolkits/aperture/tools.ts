import {
  APERTURE_OBJECTS_MAX,
  ApertureObjectCard,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { ApertureEmbedReferenceSchema } from "@t3tools/shared/apertureEmbed";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ApertureConnection from "../../../aperture/ApertureConnection.ts";
import * as ApertureEmbedToken from "../../../aperture/ApertureEmbedToken.ts";
import * as AperturePages from "../../../aperture/AperturePages.ts";
import * as AperturePreview from "../../../aperture/AperturePreview.ts";
import * as ApertureRuntime from "../../../aperture/ApertureRuntime.ts";
import * as ApertureWidgetStore from "../../../aperture/ApertureWidgetStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { APERTURE_GUIDE_TOPICS } from "../../../aperture/ApertureGuide.ts";
import * as ServerSettings from "../../../serverSettings.ts";

const NonEmptyString = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const RunIds = Schema.Array(NonEmptyString).check(Schema.isMaxLength(20));
const MetricKeys = Schema.Array(NonEmptyString).check(Schema.isMaxLength(20));
const SummaryFields = Schema.Array(NonEmptyString).check(Schema.isMaxLength(20));
const ToolFailures = OrchestratorMcpFailure;
const WidgetIdInput = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(63));
const WidgetIdGuidance =
  "Use the widgetIdPrefix from aperture_status followed by a lowercase kebab-case slug; the full id must be at most 63 characters.";
const WidgetFixLoop =
  "For compile diagnostics, make at most five fix-and-push attempts; if compilation remains blocked, explain the diagnostics and do not preview or render. Never render a failed compile.";
const WidgetDiagnosticSchema = Schema.Struct({
  file: Schema.String,
  line: Schema.Finite,
  column: Schema.Finite,
  severity: Schema.Literals(["error", "warning"]),
  text: Schema.String,
  lineText: Schema.optionalKey(Schema.String),
  formatted: Schema.String,
});
const ACCURACY_RULE =
  "Accuracy rule: every number stated about Aperture data must come from aperture_query or a rendered widget with the same asOf. Pass aperture_query's asOf to render tools.";
const OBJECT_LINK_RULE =
  "Write an object in your reply as [title](link) so it draws inline as a live chip.";
const ThreadDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
];

const ApertureConnectionStatusSchema = Schema.Struct({
  status: Schema.Literals(["connected", "unavailable", "disabled"]),
  code: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});

const ApertureViewerSchema = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
});

const ApertureProjectSchema = Schema.Struct({
  name: Schema.String,
  displayName: Schema.optionalKey(Schema.String),
});

const ApertureRunSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: Schema.String,
  createdAt: Schema.Finite,
  link: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(
    Schema.Array(Schema.Struct({ field: Schema.String, value: Schema.Unknown })),
  ),
});

const ApertureKeySchema = Schema.Struct({ key: Schema.String, kind: Schema.String });

const ApertureHistorySummarySchema = Schema.Struct({
  runId: Schema.String,
  key: Schema.String,
  min: Schema.NullOr(Schema.Finite),
  max: Schema.NullOr(Schema.Finite),
  last: Schema.NullOr(Schema.Finite),
  count: Schema.Finite,
  lastStep: Schema.NullOr(Schema.Finite),
});

const ApertureScopeSchema = Schema.Struct({
  entity: Schema.String,
  project: Schema.String,
  source: Schema.Literals(["thread", "default"]).annotate({
    description: "thread: this thread is attached to the project. default: from settings.",
  }),
});

export const ApertureStatusTool = Tool.make("aperture_status", {
  description: `Start here for any Aperture request. Check whether Aperture is enabled and reachable. Returns the viewer, projects for the default entity, configured defaults, the scope your calls use when you name no project, runtime version, and this caller's widgetIdPrefix when available. Next: aperture_query for data, aperture_guide before writing a widget or figure spec. ${ACCURACY_RULE}`,
  success: Schema.Struct({
    enabled: Schema.Boolean,
    asOf: Schema.String,
    connection: ApertureConnectionStatusSchema,
    viewer: Schema.optionalKey(ApertureViewerSchema),
    projects: Schema.Array(ApertureProjectSchema),
    defaultEntity: Schema.String,
    defaultProject: Schema.String,
    scope: ApertureScopeSchema,
    widgetIdPrefix: Schema.String,
    runtimeVersion: Schema.optionalKey(Schema.String),
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    ApertureConnection.ApertureConnection,
    ApertureRuntime.ApertureRuntime,
  ],
})
  .annotate(Tool.Title, "Aperture status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ApertureGuideTopicSchema = Schema.Literals(APERTURE_GUIDE_TOPICS);

export const ApertureGuideTool = Tool.make("aperture_guide", {
  description:
    "Read the Aperture authoring guide before writing a widget or a figure spec. Topics: overview (which tool to use and the workflow, default), widgets (the TSX widget API, useLiveHistory, the id namespace, the push, fix, preview, render loop), figures (the figure spec), examples (three working widgets). Returns text with this thread's widget id prefix already filled in.",
  parameters: Schema.Struct({ topic: Schema.optional(ApertureGuideTopicSchema) }),
  success: Schema.Struct({
    topic: ApertureGuideTopicSchema,
    topics: Schema.Array(ApertureGuideTopicSchema),
    text: Schema.String,
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: ThreadDependencies,
})
  .annotate(Tool.Title, "Aperture guide")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ApertureQueryTool = Tool.make("aperture_query", {
  description: `Query Aperture runs, metric keys, or history summaries. Use it for every number you will state; to show a chart, use aperture_figure_* or aperture_widget_*. Every result includes one server-captured asOf; history is queried with that same pinned cutoff. Runs and keys are bounded, and history accepts at most 20 run IDs and 20 keys. Runs carry their link. ${OBJECT_LINK_RULE} ${ACCURACY_RULE}`,
  parameters: Schema.Struct({
    operation: Schema.Literals(["runs", "keys", "history"]),
    entity: Schema.optional(NonEmptyString),
    project: Schema.optional(NonEmptyString),
    filter: Schema.optional(Schema.Unknown),
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).annotate({
        description: "Maximum runs or keys returned; at most 100. Defaults to 50.",
      }),
    ),
    summaryFields: Schema.optional(SummaryFields),
    runIds: Schema.optional(RunIds),
    keys: Schema.optional(MetricKeys),
    prefix: Schema.optional(NonEmptyString),
  }),
  success: Schema.Struct({
    asOf: Schema.String,
    operation: Schema.Literals(["runs", "keys", "history"]),
    entity: Schema.String,
    project: Schema.String,
    runs: Schema.optionalKey(Schema.Array(ApertureRunSchema)),
    keys: Schema.optionalKey(Schema.Array(ApertureKeySchema)),
    history: Schema.optionalKey(Schema.Array(ApertureHistorySummarySchema)),
    truncated: Schema.Boolean,
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    ApertureConnection.ApertureConnection,
  ],
})
  .annotate(Tool.Title, "Query Aperture")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ApertureFindTool = Tool.make("aperture_find", {
  description: `Find Aperture projects, runs, sweeps and other objects by name or id, best match first. Returns a card for each (title, state, detail, updated time) with its link, the full web address. ${OBJECT_LINK_RULE} For metrics or filters use aperture_query.`,
  parameters: Schema.Struct({
    text: Schema.String.check(Schema.isMaxLength(200)).annotate({
      description: "Part of a name or id. Empty lists the most recent.",
    }),
    kinds: Schema.optional(
      Schema.Array(NonEmptyString)
        .check(Schema.isMaxLength(10))
        .annotate({ description: 'Such as "project", "run" or "sweep". Omit for every kind.' }),
    ),
    entity: Schema.optional(NonEmptyString),
    project: Schema.optional(
      NonEmptyString.annotate({
        description:
          "Omit to search every project. Uses this thread's entity when entity is omitted.",
      }),
    ),
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: APERTURE_OBJECTS_MAX })).annotate({
        description: "At most 50. Defaults to 20.",
      }),
    ),
  }),
  success: Schema.Struct({
    objects: Schema.Array(
      Schema.Struct({ ...ApertureObjectCard.fields, link: Schema.optionalKey(Schema.String) }),
    ),
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    ApertureConnection.ApertureConnection,
  ],
})
  .annotate(Tool.Title, "Find Aperture objects")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ApertureAttachTool = Tool.make("aperture_attach", {
  description:
    "Attach this thread to one Aperture project, so its Aperture tools use that project when a call names none. Use it when the user says which project the thread is about. The user sees it in the thread's header and can change it.",
  parameters: Schema.Struct({
    project: Schema.NullOr(Schema.String.check(Schema.isMaxLength(257))).annotate({
      description: '"entity/project", or null to return to the default project.',
    }),
  }),
  success: Schema.Struct({ scope: ApertureScopeSchema }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    ApertureConnection.ApertureConnection,
  ],
})
  .annotate(Tool.Title, "Attach thread to Aperture project")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const PAGE_RULE =
  "It works on the page the user's last message was sent from, and on no other. If they closed it, wrote from somewhere else, or were not the last to write to this thread, the tool says so: go on without it.";

export const AperturePageReadTool = Tool.make("aperture_page_read", {
  description: `See what the user has open in Aperture: the page (project, run, sweep, comparison or fleet), how its runs are filtered, sorted and charted, the open tabs and the comparison set. Use it when they say "this run", "these", "here" or "what I'm looking at". Also lists the commands aperture_page_change takes. ${PAGE_RULE}`,
  success: Schema.Struct({
    page: Schema.Unknown,
    commands: Schema.Unknown.annotate({
      description: "Each command's id, what it does, and its input as JSON Schema.",
    }),
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    AperturePages.AperturePages,
  ],
})
  .annotate(Tool.Title, "See the open Aperture page")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const AperturePageChangeTool = Tool.make("aperture_page_change", {
  description: `Change what the user has open in Aperture: open a page, filter, sort or chart its runs, compare runs, or show a panel. Do it when they ask, or when showing beats telling; not as a side effect of answering. Call aperture_page_read first for the commands. The user sees what you did and can undo it. Returns the page as it is afterwards. ${PAGE_RULE}`,
  parameters: Schema.Struct({
    command: NonEmptyString.annotate({ description: "A command id from aperture_page_read." }),
    input: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)).annotate({
      description: "The command's input, as its schema says.",
    }),
  }),
  success: Schema.Struct({ did: Schema.String, page: Schema.Unknown }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    AperturePages.AperturePages,
  ],
})
  .annotate(Tool.Title, "Change the open Aperture page")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const ThemeOverride = Schema.optional(
  NonEmptyString.annotate({
    description:
      'An Aperture theme id such as "nature", "mint-terminal" or "parchment-dark". Omit it: charts follow the reader\'s active KM Code theme. Set it only when the user asked for a specific look.',
  }),
);

const PreviewParameters = Schema.Struct({
  entity: Schema.optional(NonEmptyString),
  project: Schema.optional(NonEmptyString),
  width: Schema.optional(
    Schema.Int.annotate({ description: "CSS pixels; the server clamps this to 320–1600." }),
  ),
  appearance: Schema.optional(Schema.Literals(["light", "dark"])),
  theme: ThemeOverride,
  asOf: Schema.optional(
    Schema.String.annotate({ description: "An ISO timestamp no later than now." }),
  ),
});

const PreviewSuccess = Schema.Struct({
  asOf: Schema.String,
  width: Schema.Int,
  capturedHeight: Schema.Int,
  runtimeVersion: Schema.String,
  dataStatus: Schema.Literals(["present", "empty", "unknown"]),
  contentHeight: Schema.Finite,
  consoleMessages: Schema.Array(Schema.String),
  embedErrors: Schema.Array(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String,
      detail: Schema.optionalKey(Schema.String),
    }),
  ),
  failedRequests: Schema.Array(
    Schema.Struct({
      method: Schema.String,
      path: Schema.String,
      status: Schema.NullOr(Schema.Finite),
      code: Schema.NullOr(Schema.String),
    }),
  ),
  screenshot: Schema.Struct({
    mimeType: Schema.Literal("image/png"),
    data: Schema.String,
    width: Schema.Int,
    height: Schema.Int,
  }),
});

export const ApertureFigurePreviewTool = Tool.make("aperture_figure_preview", {
  description: `Render a standard run-curves figure spec (aperture_guide topic "figures") in the live Aperture runtime and return a PNG with sizing and diagnostics. For rolling statistics, tables or custom layouts write a widget instead (aperture_widget_push). Use this before aperture_figure_render. The result includes its pinned asOf. ${ACCURACY_RULE}`,
  parameters: Schema.Struct({ spec: Schema.Unknown, ...PreviewParameters.fields }),
  success: PreviewSuccess,
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    AperturePreview.AperturePreview,
  ],
})
  .annotate(Tool.Title, "Preview Aperture figure")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ApertureFigureRenderTool = Tool.make("aperture_figure_render", {
  description: `Show a finished Aperture figure inline in this thread, above your final reply. Do not announce or restate it. Pass asOf from aperture_query to keep its data aligned with your prose. Defaults to pinned mode. ${ACCURACY_RULE}`,
  parameters: Schema.Struct({
    spec: Schema.Unknown,
    title: NonEmptyString,
    height: Schema.Int.check(Schema.isBetween({ minimum: 80, maximum: 2000 })),
    mode: Schema.optional(Schema.Literals(["pinned", "live"])),
    theme: ThemeOverride,
    entity: Schema.optional(NonEmptyString),
    project: Schema.optional(NonEmptyString),
    asOf: Schema.optional(
      Schema.String.annotate({ description: "An ISO timestamp no later than now." }),
    ),
  }),
  success: Schema.Struct({
    apertureEmbed: ApertureEmbedReferenceSchema,
    message: Schema.String,
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    AperturePreview.AperturePreview,
    ApertureRuntime.ApertureRuntime,
    ApertureEmbedToken.ApertureEmbedToken,
    ApertureWidgetStore.ApertureWidgetStore,
  ],
})
  .annotate(Tool.Title, "Render Aperture figure")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const ApertureWidgetPushTool = Tool.make("aperture_widget_push", {
  description: `Compile and upload agent-written TSX to Aperture's development widget store. Read aperture_guide topics "widgets" and "examples" first. ${WidgetIdGuidance} The source must default-export defineWidget({ id, ... }) with the same id you pass here; the runtime refuses a module whose defineWidget id differs. Aperture diagnostics preserve the source location and offending line. ${WidgetFixLoop} ${ACCURACY_RULE}`,
  parameters: Schema.Struct({
    source: Schema.String.check(Schema.isMinLength(1)),
    id: WidgetIdInput,
  }),
  success: Schema.Struct({
    id: Schema.String,
    version: Schema.NullOr(Schema.String),
    diagnostics: Schema.Array(WidgetDiagnosticSchema),
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    ApertureWidgetStore.ApertureWidgetStore,
  ],
})
  .annotate(Tool.Title, "Push Aperture widget")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const ApertureWidgetListTool = Tool.make("aperture_widget_list", {
  description:
    "List Aperture widgets created by this thread, using its widgetIdPrefix from aperture_status.",
  success: Schema.Struct({
    widgetIdPrefix: Schema.String,
    widgets: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        version: Schema.String,
        updatedAt: Schema.String,
      }),
    ),
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    ApertureWidgetStore.ApertureWidgetStore,
  ],
})
  .annotate(Tool.Title, "List Aperture widgets")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ApertureWidgetDeleteTool = Tool.make("aperture_widget_delete", {
  description:
    "Delete one Aperture widget and all its upstream versions, restricted to this thread's widgetIdPrefix.",
  parameters: Schema.Struct({ id: WidgetIdInput }),
  success: Schema.Struct({ id: Schema.String, deleted: Schema.Boolean }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    ApertureWidgetStore.ApertureWidgetStore,
  ],
})
  .annotate(Tool.Title, "Delete Aperture widget")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const ApertureWidgetPreviewTool = Tool.make("aperture_widget_preview", {
  description: `Preview a pinned widget version in the live Aperture runtime and return a PNG, console messages, failed bridge requests, and data status ("present", "empty" when the queries returned no points, "unknown" when no history query succeeded). Use this before aperture_widget_render and do not render when the data status is "empty". ${WidgetFixLoop} Pass the asOf from aperture_query when discussing data. ${ACCURACY_RULE}`,
  parameters: Schema.Struct({
    id: WidgetIdInput,
    version: NonEmptyString,
    ...PreviewParameters.fields,
  }),
  success: PreviewSuccess,
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    AperturePreview.AperturePreview,
  ],
})
  .annotate(Tool.Title, "Preview Aperture widget")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const ApertureWidgetRenderTool = Tool.make("aperture_widget_render", {
  description: `Show a pinned Aperture widget version inline in this thread, above your final reply. Do not announce or restate it. ${WidgetIdGuidance} Only render a version from a successful compile; never render a failed compile. ${WidgetFixLoop} Pass asOf from aperture_query to keep its data aligned with your prose. Defaults to pinned mode. ${ACCURACY_RULE}`,
  parameters: Schema.Struct({
    id: WidgetIdInput,
    version: NonEmptyString,
    title: NonEmptyString,
    height: Schema.Int.check(Schema.isBetween({ minimum: 80, maximum: 2000 })),
    mode: Schema.optional(Schema.Literals(["pinned", "live"])),
    theme: ThemeOverride,
    entity: Schema.optional(NonEmptyString),
    project: Schema.optional(NonEmptyString),
    asOf: Schema.optional(
      Schema.String.annotate({ description: "An ISO timestamp no later than now." }),
    ),
  }),
  success: Schema.Struct({
    apertureEmbed: ApertureEmbedReferenceSchema,
    message: Schema.String,
  }),
  failure: ToolFailures,
  failureMode: "return",
  dependencies: [
    ...ThreadDependencies,
    ServerSettings.ServerSettingsService,
    AperturePreview.AperturePreview,
    ApertureRuntime.ApertureRuntime,
    ApertureEmbedToken.ApertureEmbedToken,
    ApertureWidgetStore.ApertureWidgetStore,
  ],
})
  .annotate(Tool.Title, "Render Aperture widget")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

export const ApertureToolkit = Toolkit.make(
  ApertureStatusTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  ApertureGuideTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  ApertureQueryTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  ApertureFindTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  ApertureAttachTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  AperturePageReadTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  AperturePageChangeTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureFigurePreviewTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureFigureRenderTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetPushTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetListTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetDeleteTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetPreviewTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetRenderTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
);

export const ApertureStandardToolkit = Toolkit.make(
  ApertureStatusTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  ApertureGuideTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  ApertureQueryTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  ApertureFindTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  ApertureAttachTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  AperturePageReadTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  AperturePageChangeTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureFigureRenderTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetPushTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetListTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetDeleteTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
  ApertureWidgetRenderTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
);

export const ApertureFigurePreviewToolkit = Toolkit.make(
  ApertureFigurePreviewTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
);
export const ApertureWidgetPreviewToolkit = Toolkit.make(
  ApertureWidgetPreviewTool.annotate(
    McpSchema.EnabledWhen,
    McpInvocationContext.hiddenFromOutsideClients,
  ),
);

export interface ApertureToolkitSet {
  readonly standard: typeof ApertureStandardToolkit;
  readonly figurePreview: typeof ApertureFigurePreviewToolkit;
  readonly widgetPreview: typeof ApertureWidgetPreviewToolkit;
}

export const apertureToolkitsWhen = (isEnabled: () => boolean): ApertureToolkitSet => {
  const enabledWhen = McpToolAccess.threadOnlyEnabledWhen(isEnabled);
  const status = ApertureStatusTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const guide = ApertureGuideTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const query = ApertureQueryTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const find = ApertureFindTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const attach = ApertureAttachTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const pageRead = AperturePageReadTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const pageChange = AperturePageChangeTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const figurePreview = ApertureFigurePreviewTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const figureRender = ApertureFigureRenderTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const widgetPush = ApertureWidgetPushTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const widgetPreview = ApertureWidgetPreviewTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const widgetRender = ApertureWidgetRenderTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const widgetList = ApertureWidgetListTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  const widgetDelete = ApertureWidgetDeleteTool.annotate(McpSchema.EnabledWhen, enabledWhen);
  return {
    standard: Toolkit.make(
      status,
      guide,
      query,
      find,
      attach,
      pageRead,
      pageChange,
      figureRender,
      widgetPush,
      widgetList,
      widgetDelete,
      widgetRender,
    ),
    figurePreview: Toolkit.make(figurePreview),
    widgetPreview: Toolkit.make(widgetPreview),
  };
};
