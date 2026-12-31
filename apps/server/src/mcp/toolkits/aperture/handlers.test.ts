import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  type ThreadToolOverrides,
} from "@t3tools/contracts";
import { withApertureProject } from "@t3tools/shared/agentTools";
import type { ApertureEmbedTokenIssueInput } from "@t3tools/shared/apertureEmbed";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { describe, expect, it } from "@effect/vitest";

import type { ApertureObjectCard } from "@t3tools/contracts";
import * as ApertureConnection from "../../../aperture/ApertureConnection.ts";
import * as ApertureEmbedToken from "../../../aperture/ApertureEmbedToken.ts";
import * as AperturePages from "../../../aperture/AperturePages.ts";
import * as AperturePreview from "../../../aperture/AperturePreview.ts";
import * as ApertureRuntime from "../../../aperture/ApertureRuntime.ts";
import * as ApertureWidgetStore from "../../../aperture/ApertureWidgetStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell, liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as ApertureHandlers from "./handlers.ts";
import {
  ApertureAttachTool,
  ApertureFigureRenderTool,
  ApertureFindTool,
  ApertureGuideTool,
  ApertureQueryTool,
  ApertureStatusTool,
  ApertureToolkit,
  ApertureWidgetDeleteTool,
  ApertureWidgetListTool,
  ApertureWidgetPreviewTool,
  ApertureWidgetPreviewToolkit,
  ApertureWidgetPushTool,
} from "./tools.ts";

const threadId = ThreadId.make("thread-aperture");
const widgetIdPrefix = "km-thread-a-";
const widgetId = `${widgetIdPrefix}demo-widget`;
const foreignWidgetId = "km-other-t-demo-widget";
const runtimeVersion = "a".repeat(64);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeQueryBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ kind: Schema.String, as_of: Schema.optional(Schema.Number) }),
  ),
);
const decodeAttachResult = Schema.decodeUnknownEffect(ApertureAttachTool.successSchema);
const decodeFindResult = Schema.decodeUnknownEffect(ApertureFindTool.successSchema);
const decodeQueryResult = Schema.decodeUnknownEffect(ApertureQueryTool.successSchema);
const decodeFigureRenderResult = Schema.decodeUnknownEffect(ApertureFigureRenderTool.successSchema);
const decodeStatusResult = Schema.decodeUnknownEffect(ApertureStatusTool.successSchema);
const decodeWidgetListResult = Schema.decodeUnknownEffect(ApertureWidgetListTool.successSchema);
const decodeWidgetDeleteResult = Schema.decodeUnknownEffect(ApertureWidgetDeleteTool.successSchema);
const decodeGuideResult = Schema.decodeUnknownEffect(ApertureGuideTool.successSchema);
const decodeWidgetPushResult = Schema.decodeUnknownEffect(ApertureWidgetPushTool.successSchema);
const decodeWidgetPreviewResult = Schema.decodeUnknownEffect(
  ApertureWidgetPreviewTool.successSchema,
);

const apertureSettings = (enabled: boolean) => ({
  aperture: {
    enabled,
    webUrl: "http://aperture.test",
    defaultEntity: "admin",
    defaultProject: "demo",
  },
});

const historyResponse = {
  kind: "history",
  series: [
    {
      run: "run-1",
      key: "train/loss",
      step: [0, 10, 20],
      y: [3.1, 2.2, 1.9],
      y_min: [2.9, 2.0, 1.4],
      y_max: [4.2, 2.4, 2.0],
      x_last: [9, 19, 29],
      y_last: [2.8, 2.1, 1.7],
      count: [10, 10, 10],
    },
  ],
};

const runsResponse = {
  runs: [{ id: "run-1", name: "baseline", state: "finished", created_at: 1 }],
  next_cursor: null,
};

const runCard: ApertureObjectCard = {
  path: "/admin/demo/runs/run-1",
  status: "ok",
  kind: "run",
  entity: "admin",
  project: "demo",
  id: "run-1",
  title: "baseline",
  state: "finished",
  tone: "ok",
  detail: null,
  updatedAt: null,
  live: false,
};

const makeHarness = (fixture: {
  readonly queryResponse?: unknown;
  readonly toolOverrides?: ThreadToolOverrides;
  readonly enabled?: boolean;
  readonly embedErrors?: AperturePreview.AperturePreviewResult["embedErrors"];
  readonly dataStatus?: AperturePreview.AperturePreviewResult["dataStatus"];
  readonly pushDiagnostics?: ReadonlyArray<ApertureWidgetStore.ApertureWidgetDiagnostic>;
  readonly shell?: Partial<OrchestrationV2ThreadShell>;
}) =>
  Effect.gen(function* () {
    const requests = yield* Ref.make<ReadonlyArray<ApertureConnection.ApertureRequestInput>>([]);
    const searches = yield* Ref.make<ReadonlyArray<ApertureConnection.ApertureObjectSearch>>([]);
    const issued = yield* Ref.make<ReadonlyArray<ApertureEmbedTokenIssueInput>>([]);
    const widgetCalls = yield* Ref.make<ReadonlyArray<string>>([]);
    const previewCalls = yield* Ref.make(0);
    const overrides = yield* Ref.make(fixture.toolOverrides);
    const commands = yield* Ref.make<ReadonlyArray<OrchestrationV2ServerCommand>>([]);
    const layerThreads = Layer.effect(
      ThreadManagementService.ThreadManagementService,
      Effect.map(ThreadManagementService.ThreadManagementService, (live) =>
        ThreadManagementService.ThreadManagementService.of({
          ...live,
          getThreadShell: (id) =>
            Ref.get(overrides).pipe(
              Effect.map((toolOverrides) => ({
                ...liveThreadShell(id),
                ...fixture.shell,
                ...(toolOverrides === undefined ? {} : { toolOverrides }),
              })),
            ),
          dispatch: (command) =>
            Ref.update(commands, (all) => [...all, command]).pipe(
              Effect.andThen(
                command.type === "thread.aperture-project.set"
                  ? Ref.update(overrides, (current) =>
                      withApertureProject(current, command.aperture),
                    )
                  : Effect.void,
              ),
              Effect.as({ sequence: 1, storedEvents: [] }),
            ),
        }),
      ),
    ).pipe(Layer.provide(liveThreadsLayer));
    const dependencies = Layer.mergeAll(
      layerThreads,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:aperture"),
        requestNamespace: "provider:aperture",
        thread: {
          threadId,
          providerSessionId: "provider:aperture",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
        issuedAt: 0,
      }),
      ServerSettings.layerTest(apertureSettings(fixture.enabled ?? true)),
      Layer.succeed(ApertureConnection.ApertureConnection, {
        viewer: Effect.succeed({
          user: { id: "viewer-1", username: "viewer" },
          memberships: [],
        }),
        projects: () => Effect.succeed([]),
        readableProjectsIn: (entity) =>
          entity === "broken"
            ? Effect.fail({
                _tag: "ApertureConnectionError" as const,
                code: "bad_response" as const,
                message: "Aperture returned HTTP 502.",
              })
            : Effect.succeed(entity === "research" ? [{ entity, project: "llm" }] : []),
        readableProjects: Effect.succeed([]),
        health: Effect.succeed(true),
        ready: Effect.succeed(true),
        resolveObjects: (paths) =>
          Effect.succeed(paths.map((path) => ({ path, status: "unavailable" }))),
        searchObjects: (search) =>
          Ref.update(searches, (all) => [...all, search]).pipe(Effect.as([runCard])),
        request: (input) =>
          Ref.update(requests, (all) => [...all, input]).pipe(
            Effect.as(
              HttpClientResponse.fromWeb(
                HttpClientRequest.post(input.path),
                new Response(encodeJson(fixture.queryResponse ?? historyResponse), { status: 200 }),
              ),
            ),
          ),
      } satisfies ApertureConnection.ApertureConnection["Service"]),
      Layer.succeed(AperturePages.AperturePages, {
        serve: () => Stream.never,
        answer: () => Effect.void,
        wrote: () => Effect.void,
        ask: () => Effect.succeed(encodeJson({ page: { title: "llm" }, commands: [] })),
      }),
      Layer.succeed(ApertureRuntime.ApertureRuntime, {
        getLatest: Effect.succeed({ version: runtimeVersion, bytes: new Uint8Array() }),
        getCached: () => Effect.succeed(null),
      } satisfies ApertureRuntime.ApertureRuntime["Service"]),
      Layer.succeed(AperturePreview.AperturePreview, {
        preview: (input) =>
          Ref.update(previewCalls, (count) => count + 1).pipe(
            Effect.as({
              png: new Uint8Array([137, 80, 78, 71]),
              width: input.width,
              contentHeight: 312.4,
              capturedHeight: 313,
              consoleMessages: [],
              embedErrors: fixture.embedErrors ?? [],
              failedRequests: [],
              dataStatus: fixture.dataStatus ?? "unknown",
              runtimeVersion,
            }),
          ),
      } satisfies AperturePreview.AperturePreview["Service"]),
      Layer.succeed(ApertureEmbedToken.ApertureEmbedToken, {
        issue: (input) =>
          Ref.update(issued, (all) => [...all, input]).pipe(Effect.as("signed-embed-token")),
        verify: () => Effect.succeedNone,
      } satisfies ApertureEmbedToken.ApertureEmbedToken["Service"]),
      Layer.succeed(ApertureWidgetStore.ApertureWidgetStore, {
        push: (input) =>
          Ref.update(widgetCalls, (all) => [...all, `push:${input.id}`]).pipe(
            Effect.as({
              id: input.id,
              version: fixture.pushDiagnostics === undefined ? "c".repeat(64) : null,
              diagnostics: fixture.pushDiagnostics ?? [],
            }),
          ),
        module: ({ id }) =>
          Ref.update(widgetCalls, (all) => [...all, `module:${id}`]).pipe(
            Effect.as("export default function Widget() {}"),
          ),
        list: ({ prefix }) =>
          Ref.update(widgetCalls, (all) => [...all, `list:${prefix}`]).pipe(
            Effect.as([
              {
                id: `${prefix}demo-widget`,
                version: "d".repeat(64),
                updatedAt: "2026-11-04T00:00:00.000Z",
              },
            ]),
          ),
        delete: ({ id }) => Ref.update(widgetCalls, (all) => [...all, `delete:${id}`]),
      } satisfies ApertureWidgetStore.ApertureWidgetStore["Service"]),
      NodeServices.layer,
    );
    const layer = Layer.mergeAll(
      McpToolAccess.HandlersLayer.layer(ApertureHandlers.layerStandard),
      McpToolAccess.HandlersLayer.layer(ApertureHandlers.layerFigurePreview),
      McpToolAccess.HandlersLayer.layer(ApertureHandlers.layerWidgetPreview),
    ).pipe(Layer.provideMerge(dependencies));
    return { layer, requests, searches, commands, issued, widgetCalls, previewCalls };
  });

describe("Aperture MCP tools", () => {
  it.effect("reaches the user's page only while they were the last to write to the thread", () =>
    Effect.gen(function* () {
      const at = (iso: string) => DateTime.makeUnsafe(iso);
      const theirs = at("2026-12-30T10:00:00.000Z");
      const readWith = (shell: Partial<OrchestrationV2ThreadShell>) =>
        makeHarness({ shell }).pipe(
          Effect.flatMap(({ layer }) =>
            Effect.gen(function* () {
              const toolkit = yield* ApertureToolkit;
              const results = yield* toolkit
                .handle("aperture_page_read", {})
                .pipe(Stream.unwrap, Stream.runCollect);
              return encodeJson(results.at(-1)?.result);
            }).pipe(Effect.provide(layer)),
          ),
        );
      expect(
        yield* readWith({ latestUserMessageAt: theirs, latestUserAuthoredMessageAt: theirs }),
      ).toContain('"title":"llm"');
      // A schedule, a wake or another agent wrote since, or nobody ever did.
      for (const shell of [
        {
          latestUserMessageAt: at("2026-12-30T11:00:00.000Z"),
          latestUserAuthoredMessageAt: theirs,
        },
        { latestUserMessageAt: theirs, latestUserAuthoredMessageAt: null },
      ]) {
        expect(yield* readWith(shell)).toContain("No Aperture page is open");
      }
    }),
  );

  it.effect("pins history to the asOf it reports, and renders with that same asOf", () =>
    makeHarness({}).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const queried = yield* toolkit
            .handle("aperture_query", {
              operation: "history",
              runIds: ["run-1"],
              keys: ["train/loss"],
            })
            .pipe(Stream.unwrap, Stream.runCollect);
          const query = yield* decodeQueryResult(queried.at(-1)?.result);
          const { asOf } = query;
          expect(query.history).toEqual([
            {
              runId: "run-1",
              key: "train/loss",
              min: 1.4,
              max: 4.2,
              last: 1.7,
              count: 30,
              lastStep: 29,
            },
          ]);
          const [request] = yield* Ref.get(harness.requests);
          expect(decodeQueryBody(request?.body)).toMatchObject({
            kind: "history",
            as_of: Date.parse(asOf) / 1000,
          });

          const rendered = yield* toolkit
            .handle("aperture_figure_render", {
              spec: { kind: "line", runs: ["run-1"], key: "train/loss" },
              title: "Loss",
              height: 300,
              asOf,
            })
            .pipe(Stream.unwrap, Stream.runCollect);
          const render = yield* decodeFigureRenderResult(rendered.at(-1)?.result);
          expect(render.apertureEmbed).toMatchObject({
            kind: "figure",
            entity: "admin",
            project: "demo",
            mode: "pinned",
            asOf,
            height: 313,
            runtime: { version: runtimeVersion },
            embedToken: "signed-embed-token",
          });
          expect(yield* Ref.get(harness.issued)).toMatchObject([
            { threadId, entity: "admin", project: "demo", asOf },
          ]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect("finds objects with the address that draws them inline, and links queried runs", () =>
    makeHarness({ queryResponse: runsResponse }).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const link = "http://aperture.test/admin/demo/runs/run-1";
          const found = yield* toolkit
            .handle("aperture_find", { text: "base", kinds: ["run"], project: "demo", limit: 5 })
            .pipe(Stream.unwrap, Stream.runCollect);
          expect(yield* decodeFindResult(found.at(-1)?.result)).toEqual({
            objects: [{ ...runCard, link }],
          });
          expect(yield* Ref.get(harness.searches)).toEqual([
            { text: "base", kinds: ["run"], entity: "admin", project: "demo", limit: 5 },
          ]);

          const queried = yield* toolkit
            .handle("aperture_query", { operation: "runs" })
            .pipe(Stream.unwrap, Stream.runCollect);
          const query = yield* decodeQueryResult(queried.at(-1)?.result);
          expect(query.runs?.map((run) => run.link)).toEqual([link]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect("takes the scope from the call, then the thread, then settings", () =>
    makeHarness({
      queryResponse: runsResponse,
      toolOverrides: { aperture: { entity: "research", project: "llm" } },
    }).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const scopeOf = (input: { readonly entity?: string; readonly project?: string }) =>
            toolkit.handle("aperture_query", { operation: "runs", ...input }).pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.flatMap((results) => decodeQueryResult(results.at(-1)?.result)),
              Effect.map(({ entity, project }) => `${entity}/${project}`),
            );
          expect(yield* scopeOf({})).toBe("research/llm");
          expect(yield* scopeOf({ project: "vision" })).toBe("research/vision");
          // Another entity keeps settings' project, never the thread's.
          expect(yield* scopeOf({ entity: "admin" })).toBe("admin/demo");
          expect(yield* scopeOf({ entity: "lab", project: "x" })).toBe("lab/x");

          yield* toolkit
            .handle("aperture_find", { text: "base" })
            .pipe(Stream.unwrap, Stream.runCollect);
          yield* toolkit
            .handle("aperture_find", { text: "base", project: "vision" })
            .pipe(Stream.unwrap, Stream.runCollect);
          expect((yield* Ref.get(harness.searches)).map(({ entity }) => entity)).toEqual([
            undefined,
            "research",
          ]);

          const status = yield* toolkit
            .handle("aperture_status", {})
            .pipe(Stream.unwrap, Stream.runCollect);
          expect((yield* decodeStatusResult(status.at(-1)?.result)).scope).toEqual({
            entity: "research",
            project: "llm",
            source: "thread",
          });
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect("attaches only its own thread, to a project the key can read", () =>
    makeHarness({ toolOverrides: { skills: { "grill-me": false } } }).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const attach = (project: string | null) =>
            toolkit.handle("aperture_attach", { project }).pipe(
              Stream.unwrap,
              Stream.runCollect,
              Effect.map((results) => results.at(-1)),
            );
          for (const refused of ["research/secret", "research", "research/llm/runs"]) {
            expect(yield* attach(refused)).toMatchObject({
              isFailure: true,
              result: { code: "invalid_request" },
            });
          }
          // Aperture failing says nothing about the project.
          expect(yield* attach("broken/llm")).toMatchObject({
            isFailure: true,
            result: { code: "orchestration_error", message: "Aperture returned HTTP 502." },
          });
          expect(yield* Ref.get(harness.commands)).toEqual([]);

          const attached = yield* attach("research/llm");
          expect((yield* decodeAttachResult(attached?.result)).scope).toEqual({
            entity: "research",
            project: "llm",
            source: "thread",
          });
          const detached = yield* attach(null);
          expect((yield* decodeAttachResult(detached?.result)).scope).toEqual({
            entity: "admin",
            project: "demo",
            source: "default",
          });
          expect(yield* Ref.get(harness.commands)).toMatchObject([
            {
              type: "thread.aperture-project.set",
              threadId,
              aperture: { entity: "research", project: "llm" },
            },
            {
              type: "thread.aperture-project.set",
              threadId,
              aperture: null,
            },
          ]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect("attaches nothing while Aperture is off", () =>
    makeHarness({ enabled: false }).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const results = yield* toolkit
            .handle("aperture_attach", { project: "research/llm" })
            .pipe(Stream.unwrap, Stream.runCollect);
          expect(results.at(-1)).toMatchObject({
            isFailure: true,
            result: { code: "capability_denied" },
          });
          expect(yield* Ref.get(harness.commands)).toEqual([]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect("reports a thread-scoped widget prefix and lists/deletes only that namespace", () =>
    makeHarness({}).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const statusResults = yield* toolkit
            .handle("aperture_status", {})
            .pipe(Stream.unwrap, Stream.runCollect);
          const status = yield* decodeStatusResult(statusResults.at(-1)?.result);
          expect(status.widgetIdPrefix).toBe(widgetIdPrefix);

          const listedResults = yield* toolkit
            .handle("aperture_widget_list", {})
            .pipe(Stream.unwrap, Stream.runCollect);
          const listed = yield* decodeWidgetListResult(listedResults.at(-1)?.result);
          expect(listed).toEqual({
            widgetIdPrefix,
            widgets: [
              {
                id: widgetId,
                version: "d".repeat(64),
                updatedAt: "2026-11-04T00:00:00.000Z",
              },
            ],
          });

          const deletedResults = yield* toolkit
            .handle("aperture_widget_delete", { id: widgetId })
            .pipe(Stream.unwrap, Stream.runCollect);
          const deleted = yield* decodeWidgetDeleteResult(deletedResults.at(-1)?.result);
          expect(deleted).toEqual({ id: widgetId, deleted: true });
          expect(yield* Ref.get(harness.widgetCalls)).toEqual([
            `list:${widgetIdPrefix}`,
            `delete:${widgetId}`,
          ]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect(
    "returns the guide with this thread's widget id prefix filled in, defaulting to the overview",
    () =>
      makeHarness({}).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const toolkit = yield* ApertureToolkit;
            const overviewResults = yield* toolkit
              .handle("aperture_guide", {})
              .pipe(Stream.unwrap, Stream.runCollect);
            const overview = yield* decodeGuideResult(overviewResults.at(-1)?.result);
            expect(overview.topic).toBe("overview");
            expect(overview.topics).toEqual(["overview", "widgets", "figures", "examples"]);

            const widgetsResults = yield* toolkit
              .handle("aperture_guide", { topic: "widgets" })
              .pipe(Stream.unwrap, Stream.runCollect);
            const widgets = yield* decodeGuideResult(widgetsResults.at(-1)?.result);
            expect(widgets.text).toContain(`id: "${widgetIdPrefix}my-widget"`);
            expect(widgets.text).not.toContain("PREFIX");
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
  );

  it.effect("returns original diagnostics, formatted locations, and source lines", () =>
    makeHarness({
      pushDiagnostics: [
        {
          file: "widget.tsx",
          line: 2,
          column: 4,
          severity: "error",
          text: "Unexpected token",
        },
        {
          file: "widget.tsx",
          line: 1,
          column: 1,
          severity: "warning",
          text: "Unused value",
          lineText: " upstream line text ",
        },
      ],
    }).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const pushedResults = yield* toolkit
            .handle("aperture_widget_push", {
              id: widgetId,
              source: "first line\r\n  source line  \r\nthird line",
            })
            .pipe(Stream.unwrap, Stream.runCollect);
          const pushed = yield* decodeWidgetPushResult(pushedResults.at(-1)?.result);
          expect(pushed.diagnostics).toEqual([
            {
              file: "widget.tsx",
              line: 2,
              column: 4,
              severity: "error",
              text: "Unexpected token",
              lineText: "  source line  ",
              formatted: "widget.tsx:2:4: error: Unexpected token",
            },
            {
              file: "widget.tsx",
              line: 1,
              column: 1,
              severity: "warning",
              text: "Unused value",
              lineText: " upstream line text ",
              formatted: "widget.tsx:1:1: warning: Unused value",
            },
          ]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect(
    "reports preview data status and rejects foreign-thread widget ids before side effects",
    () =>
      makeHarness({ dataStatus: "empty" }).pipe(
        Effect.flatMap((harness) =>
          Effect.gen(function* () {
            const toolkit = yield* ApertureToolkit;
            const previewToolkit = yield* ApertureWidgetPreviewToolkit;
            const previewResults = yield* previewToolkit
              .handle("aperture_widget_preview", {
                id: widgetId,
                version: "a".repeat(64),
              })
              .pipe(Stream.unwrap, Stream.runCollect);
            const preview = yield* decodeWidgetPreviewResult(previewResults.at(-1)?.result);
            expect(preview.dataStatus).toBe("empty");

            const foreignPush = yield* toolkit
              .handle("aperture_widget_push", { id: foreignWidgetId, source: "source" })
              .pipe(Stream.unwrap, Stream.runCollect);
            expect(foreignPush.at(-1)).toMatchObject({
              isFailure: true,
              result: { code: "invalid_request" },
            });

            const foreignPreview = yield* previewToolkit
              .handle("aperture_widget_preview", {
                id: foreignWidgetId,
                version: "a".repeat(64),
              })
              .pipe(Stream.unwrap, Stream.runCollect);
            expect(foreignPreview.at(-1)).toMatchObject({
              isFailure: true,
              result: { code: "invalid_request" },
            });

            const foreignRender = yield* toolkit
              .handle("aperture_widget_render", {
                id: foreignWidgetId,
                version: "a".repeat(64),
                title: "Foreign",
                height: 300,
              })
              .pipe(Stream.unwrap, Stream.runCollect);
            expect(foreignRender.at(-1)).toMatchObject({
              isFailure: true,
              result: { code: "invalid_request" },
            });

            const foreignDelete = yield* toolkit
              .handle("aperture_widget_delete", { id: foreignWidgetId })
              .pipe(Stream.unwrap, Stream.runCollect);
            expect(foreignDelete.at(-1)).toMatchObject({
              isFailure: true,
              result: { code: "invalid_request" },
            });

            expect(yield* Ref.get(harness.widgetCalls)).toEqual([]);
            expect(yield* Ref.get(harness.previewCalls)).toBe(1);
            expect(yield* Ref.get(harness.issued)).toEqual([]);
          }).pipe(Effect.provide(harness.layer)),
        ),
      ),
  );

  it.effect("refuses to render a figure the runtime rejects, and issues no embed token", () =>
    makeHarness({
      embedErrors: [{ code: "spec_invalid", message: "Unknown figure kind." }],
    }).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const rendered = yield* toolkit
            .handle("aperture_figure_render", { spec: { kind: "pie" }, title: "Pie", height: 300 })
            .pipe(Stream.unwrap, Stream.runCollect);
          expect(rendered.at(-1)).toMatchObject({
            isFailure: true,
            result: { code: "invalid_request", message: expect.stringContaining("spec_invalid") },
          });
          expect(yield* Ref.get(harness.issued)).toEqual([]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect("refuses an asOf later than the server clock", () =>
    makeHarness({}).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const rendered = yield* toolkit
            .handle("aperture_figure_render", {
              spec: { kind: "line" },
              title: "Loss",
              height: 300,
              asOf: "2999-01-01T00:00:00.000Z",
            })
            .pipe(Stream.unwrap, Stream.runCollect);
          expect(rendered.at(-1)).toMatchObject({
            isFailure: true,
            result: { code: "invalid_request" },
          });
          expect(yield* Ref.get(harness.issued)).toEqual([]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect("refuses queries while Aperture is disabled, without contacting it", () =>
    makeHarness({ enabled: false }).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const queried = yield* toolkit
            .handle("aperture_query", { operation: "runs" })
            .pipe(Stream.unwrap, Stream.runCollect);
          expect(queried.at(-1)).toMatchObject({
            isFailure: true,
            result: { code: "capability_denied" },
          });
          expect(yield* Ref.get(harness.requests)).toEqual([]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );

  it.effect("rejects a render height outside the transcript bounds before running", () =>
    makeHarness({}).pipe(
      Effect.flatMap((harness) =>
        Effect.gen(function* () {
          const toolkit = yield* ApertureToolkit;
          const rendered = yield* toolkit
            .handle("aperture_figure_render", {
              spec: { kind: "line" },
              title: "Loss",
              height: 40,
            })
            .pipe(Stream.unwrap, Stream.runCollect);
          expect(rendered.at(-1)).toMatchObject({
            isFailure: true,
            result: { reason: { _tag: "ToolParameterValidationError" } },
          });
          expect(yield* Ref.get(harness.issued)).toEqual([]);
        }).pipe(Effect.provide(harness.layer)),
      ),
    ),
  );
});
