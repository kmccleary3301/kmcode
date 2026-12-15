import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { ApertureConnectionError as ApertureConnectionErrorType } from "@t3tools/contracts";
import type { ApertureEmbedTokenPayload } from "@t3tools/shared/apertureEmbed";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ApertureConnection from "./ApertureConnection.ts";
import { authorizeApertureEmbedRequest } from "./ApertureEmbedPolicy.ts";
import * as ApertureRuntime from "./ApertureRuntime.ts";
import * as ApertureWidgetStore from "./ApertureWidgetStore.ts";
import * as HeadlessChrome from "../htmlRender/headlessChrome.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as PreviewBrowserHost from "../preview/PreviewBrowserHost.ts";
import { APERTURE_RUNTIME_CONTENT_SECURITY_POLICY } from "../http.ts";

const MAX_PREVIEW_WIDTH = 1_600;
const MIN_PREVIEW_WIDTH = 320;
const MAX_PREVIEW_RESPONSE_BYTES = 16 * 1024 * 1024;
const PREVIEW_RUNTIME_PATH = "/__aperture_runtime.html";
const PREVIEW_BRIDGE_PREFIX = "/__aperture_preview";
const CAPTURE_READY_EXPRESSION = "window.__aperturePreview.ready";
const CAPTURE_HEIGHT_EXPRESSION = "window.__aperturePreview.contentHeight";

export interface AperturePreviewInput {
  readonly kind: "figure" | "widget";
  readonly spec?: unknown;
  readonly widget?: { readonly id: string; readonly version: string };
  readonly entity: string;
  readonly project: string;
  readonly asOf: string;
  readonly width: number;
  readonly appearance: "light" | "dark";
  /** An Aperture theme id to render with instead of the appearance default. */
  readonly vizTheme?: string;
}

export interface AperturePreviewResult {
  readonly png: Uint8Array;
  readonly width: number;
  readonly contentHeight: number;
  readonly capturedHeight: number;
  readonly consoleMessages: ReadonlyArray<string>;
  readonly embedErrors: ReadonlyArray<{
    readonly code: string;
    readonly message: string;
    readonly detail?: string;
  }>;
  readonly failedRequests: ReadonlyArray<{
    readonly method: string;
    readonly path: string;
    readonly status: number | null;
    readonly code: string | null;
  }>;
  readonly runtimeVersion: string;
  readonly dataStatus: "present" | "empty" | "unknown";
}

export type AperturePreviewErrorCode =
  | "browser_unavailable"
  | "runtime_unavailable"
  | "widget_unavailable"
  | "timeout"
  | "render_failed";

export class AperturePreviewError extends Schema.TaggedError<AperturePreviewError>()(
  "AperturePreviewError",
  {
    code: Schema.Literals([
      "browser_unavailable",
      "runtime_unavailable",
      "widget_unavailable",
      "timeout",
      "render_failed",
    ]),
    message: Schema.String,
  },
) {}

export class AperturePreview extends Context.Service<
  AperturePreview,
  {
    readonly preview: (
      input: AperturePreviewInput,
    ) => Effect.Effect<AperturePreviewResult, AperturePreviewError>;
  }
>()("t3/aperture/AperturePreview") {}

interface PreviewResponseBytesAccumulator {
  readonly chunks: Array<Uint8Array<ArrayBufferLike>>;
  readonly byteLength: number;
}
type PreviewDataStatus = AperturePreviewResult["dataStatus"];
type PreviewDataQueryKind = "history" | "runs";

interface PreviewArrowTable {
  readonly position: number;
  readonly vtable: number;
  readonly vtableLength: number;
  readonly objectLength: number;
}

const PREVIEW_RESPONSE_UTF8 = new TextDecoder("utf-8", { fatal: true });
const isPreviewRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const previewDataQueryKind = (
  method: string,
  path: string,
  body: string | null,
): PreviewDataQueryKind | null => {
  const pathname = path.includes("?") ? path.slice(0, path.indexOf("?")) : path;
  if (method !== "POST" || pathname !== "/api/v1/query" || body === null) return null;
  let request: unknown;
  try {
    request = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isPreviewRecord(request)) return null;
  return request.kind === "history" || request.kind === "runs" ? request.kind : null;
};

const previewArrowTable = (
  view: DataView,
  position: number,
  start: number,
  end: number,
): PreviewArrowTable | null => {
  if (position < start || position + 4 > end) return null;
  const vtable = position - view.getInt32(position, true);
  if (vtable < start || vtable + 4 > end) return null;
  const vtableLength = view.getUint16(vtable, true);
  const objectLength = view.getUint16(vtable + 2, true);
  if (
    vtableLength < 4 ||
    vtable + vtableLength > end ||
    objectLength < 4 ||
    position + objectLength > end
  )
    return null;
  return { position, vtable, vtableLength, objectLength };
};

const previewArrowField = (
  view: DataView,
  table: PreviewArrowTable,
  id: number,
  length: number,
  end: number,
): number | null => {
  const slot = table.vtable + 4 + id * 2;
  if (slot + 2 > table.vtable + table.vtableLength) return null;
  const offset = view.getUint16(slot, true);
  if (offset === 0 || offset + length > table.objectLength) return null;
  const position = table.position + offset;
  return position + length <= end ? position : null;
};

const previewArrowStreamHasRows = (bytes: Uint8Array): boolean | undefined => {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let position = 0;
    let hasSchema = false;
    let hasRows = false;
    while (position < view.byteLength) {
      if (position + 4 > view.byteLength) return undefined;
      let metadataLength = view.getInt32(position, true);
      let metadataStart = position + 4;
      if (metadataLength === -1) {
        if (position + 8 > view.byteLength) return undefined;
        metadataLength = view.getInt32(position + 4, true);
        metadataStart = position + 8;
      } else if (metadataLength < 0) {
        return undefined;
      }
      if (metadataLength === 0)
        return hasSchema && metadataStart === view.byteLength ? hasRows : undefined;
      const metadataEnd = metadataStart + metadataLength;
      if (metadataLength < 4 || metadataEnd > view.byteLength) return undefined;
      const message = previewArrowTable(
        view,
        metadataStart + view.getUint32(metadataStart, true),
        metadataStart,
        metadataEnd,
      );
      if (message === null) return undefined;
      const version = previewArrowField(view, message, 0, 2, metadataEnd);
      const headerType = previewArrowField(view, message, 1, 1, metadataEnd);
      const headerOffset = previewArrowField(view, message, 2, 4, metadataEnd);
      const bodyLengthField = previewArrowField(view, message, 3, 8, metadataEnd);
      if (
        version === null ||
        headerType === null ||
        headerOffset === null ||
        view.getInt16(version, true) < 3
      )
        return undefined;
      const header = previewArrowTable(
        view,
        headerOffset + view.getUint32(headerOffset, true),
        metadataStart,
        metadataEnd,
      );
      if (header === null) return undefined;
      const bodyLength = bodyLengthField === null ? 0n : view.getBigInt64(bodyLengthField, true);
      if (bodyLength < 0n || bodyLength > BigInt(view.byteLength - metadataEnd)) return undefined;
      if (view.getUint8(headerType) === 1) {
        if (hasSchema) return undefined;
        hasSchema = true;
      } else if (view.getUint8(headerType) === 3 && hasSchema) {
        const rowCountField = previewArrowField(view, header, 0, 8, metadataEnd);
        const rowCount = rowCountField === null ? 0n : view.getBigInt64(rowCountField, true);
        if (rowCount < 0n) return undefined;
        hasRows ||= rowCount > 0n;
      } else {
        return undefined;
      }
      position = metadataEnd + Number(bodyLength);
    }
  } catch {
    return undefined;
  }
  return undefined;
};

const inspectJsonPreviewData = (
  bytes: Uint8Array,
  kind: PreviewDataQueryKind,
): PreviewDataStatus => {
  let response: unknown;
  try {
    response = JSON.parse(PREVIEW_RESPONSE_UTF8.decode(bytes));
  } catch {
    return "unknown";
  }
  if (!isPreviewRecord(response) || response.kind !== kind) return "unknown";
  if (kind === "history") {
    if (!Array.isArray(response.series)) return "unknown";
    let hasRows = false;
    for (const series of response.series) {
      if (
        !isPreviewRecord(series) ||
        typeof series.run !== "string" ||
        typeof series.key !== "string" ||
        !Array.isArray(series.step) ||
        !Array.isArray(series.x) ||
        !Array.isArray(series.y)
      )
        return "unknown";
      const points = series.step.length;
      if (series.x.length !== points || series.y.length !== points) return "unknown";
      hasRows ||= points > 0;
    }
    return hasRows ? "present" : "empty";
  }
  if (!Array.isArray(response.runs)) return "unknown";
  for (const run of response.runs) {
    if (!isPreviewRecord(run) || typeof run.id !== "string") return "unknown";
  }
  return response.runs.length > 0 ? "present" : "empty";
};

export function inspectAperturePreviewDataResponse(input: {
  readonly kind: "history" | "runs";
  readonly status: number;
  readonly contentType: string | undefined;
  readonly bytes: Uint8Array;
}): PreviewDataStatus {
  if (input.status < 200 || input.status >= 300) return "unknown";
  const mediaType = input.contentType?.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType === "application/json") return inspectJsonPreviewData(input.bytes, input.kind);
  if (mediaType === "application/vnd.apache.arrow.stream") {
    const hasRows = previewArrowStreamHasRows(input.bytes);
    return hasRows === undefined ? "unknown" : hasRows ? "present" : "empty";
  }
  return "unknown";
}

export function resolveAperturePreviewDataStatus(
  observations: ReadonlyArray<PreviewDataStatus>,
): PreviewDataStatus {
  if (observations.includes("present")) return "present";
  return observations.length > 0 && observations.every((status) => status === "empty")
    ? "empty"
    : "unknown";
}

const PreviewHostStateSchema = Schema.Struct({
  embedErrors: Schema.Array(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String,
      detail: Schema.optional(Schema.String),
    }),
  ),
});
const decodePreviewHostState = Schema.decodeUnknownOption(PreviewHostStateSchema);

const previewError = (code: AperturePreviewErrorCode, message: string): AperturePreviewError =>
  new AperturePreviewError({ code, message });

const connectionError = (
  code: ApertureConnectionErrorType["code"],
  message: string,
): ApertureConnectionErrorType => ({ _tag: "ApertureConnectionError", code, message });

const jsonResponse = (
  status: number,
  statusText: string,
  body: { readonly code: string; readonly message: string },
): HeadlessChrome.HtmlRenderBrowserResponse => ({
  status,
  statusText,
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: new TextEncoder().encode(JSON.stringify(body)),
});

export function authorizeAperturePreviewRequest(input: {
  readonly entity: string;
  readonly project: string;
  readonly asOf: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body: string | null;
}) {
  const token: ApertureEmbedTokenPayload = {
    refId: "preview",
    threadId: "preview",
    entity: input.entity,
    project: input.project,
    asOf: input.asOf,
  };
  return authorizeApertureEmbedRequest({
    request: {
      method: input.method,
      mode: "pinned",
      path: input.path,
      body: input.body,
    },
    token,
  });
}

const previewHostDocument = (input: {
  readonly kind: AperturePreviewInput["kind"];
  readonly spec?: unknown;
  readonly widget?: { readonly id: string; readonly version: string; readonly code: string };
  readonly entity: string;
  readonly project: string;
  readonly asOf: string;
  readonly width: number;
  readonly appearance: AperturePreviewInput["appearance"];
  readonly vizTheme?: string;
}) => {
  const serialized = JSON.stringify(input);
  if (serialized === undefined)
    throw new Error("Aperture preview initialization is not serializable.");
  const config = serialized.replaceAll("<", "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;min-height:0;background:${input.appearance === "dark" ? "#17191c" : "#ffffff"}}iframe{display:block;width:100%;height:200px;border:0}</style></head><body><iframe id="aperture-runtime" sandbox="allow-scripts" src="${PREVIEW_RUNTIME_PATH}"></iframe><script>(()=>{
const config=${config};
const frame=document.getElementById("aperture-runtime");
const state={contentHeight:null,embedErrors:[],pending:0,fetched:0};
const ready=Promise.withResolvers();
state.ready=ready.promise;
window.__aperturePreview=state;
const snapshot=()=>({embedErrors:state.embedErrors.slice()});
let quietTimer;
const maybeReady=()=>{
  if(state.embedErrors.length){clearTimeout(quietTimer);ready.resolve(snapshot());return}
  // A figure first sizes its loading state, then fetches its data; only a figure with data is settled.
  // A widget's live-history hook publishes a response up to 250 ms after it lands, so its quiet window is longer.
  const settled=()=>state.contentHeight!==null&&state.pending===0&&(config.kind!=="figure"||state.fetched>0);
  if(!settled())return;
  clearTimeout(quietTimer);
  quietTimer=setTimeout(()=>{if(settled())ready.resolve(snapshot())},config.kind==="widget"?400:180);
};
const send=(message,transfer=[])=>frame.contentWindow&&frame.contentWindow.postMessage({v:1,...message},"*",transfer);
const controllers=new Map();
const failedFetch=(id,error)=>send({type:"embed/fetch-error",id,code:"unreachable",message:String(error&&error.message||error)});
const bridgeFetch=async message=>{
  state.pending+=1;
  const controller=new AbortController();
  controllers.set(message.id,controller);
  try{
    const headers={};
    if(typeof message.accept==="string")headers.Accept=message.accept;
    if(message.body!==null)headers["Content-Type"]="application/json";
    const response=await fetch(new URL("${PREVIEW_BRIDGE_PREFIX}"+message.path,location.href),{
      method:message.method,headers,body:message.body===null?undefined:message.body,signal:controller.signal
    });
    send({type:"embed/fetch-head",id:message.id,status:response.status,statusText:response.statusText,headers:Array.from(response.headers.entries())});
    if(response.body){
      const reader=response.body.getReader();
      while(true){
        const result=await reader.read();
        if(result.done)break;
        const bytes=result.value.buffer.slice(result.value.byteOffset,result.value.byteOffset+result.value.byteLength);
        send({type:"embed/fetch-chunk",id:message.id,bytes},[bytes]);
      }
    }
    send({type:"embed/fetch-end",id:message.id});
  }catch(error){if(!(error&&error.name==="AbortError"))failedFetch(message.id,error)}
  finally{controllers.delete(message.id);state.pending-=1;state.fetched+=1;maybeReady()}
};
window.addEventListener("message",event=>{
  if(event.source!==frame.contentWindow||!event.data||typeof event.data!=="object"||event.data.v!==1)return;
  const message=event.data;
  if(message.type==="embed/ready"){
    if(message.protocol!==1){state.embedErrors.push({code:"protocol",message:"Unsupported Aperture embed protocol."});maybeReady();return}
    const init={v:1,type:"embed/init",kind:config.kind,entity:config.entity,project:config.project,
      theme:{appearance:config.appearance,vizTheme:config.vizTheme??(config.appearance==="dark"?"mint-terminal":"github-light"),tokens:{}},
      mode:{kind:"pinned",asOf:config.asOf},size:{width:config.width,maxHeight:2000}};
    if(config.spec!==undefined)init.spec=config.spec;
    if(config.widget!==undefined)init.widget=config.widget;
    send(init);
    return;
  }
  if(message.type==="embed/fetch"&&typeof message.id==="string"&&typeof message.path==="string"&&
      (message.method==="GET"||message.method==="POST")&&(message.body===null||typeof message.body==="string")){
    void bridgeFetch(message);
    return;
  }
  if(message.type==="embed/fetch-abort"&&typeof message.id==="string"){
    controllers.get(message.id)?.abort();
    return;
  }
  if(message.type==="embed/size"&&typeof message.height==="number"&&Number.isFinite(message.height)){
    state.contentHeight=message.height;
    frame.style.height=Math.max(80,Math.min(2000,message.height))+"px";
    maybeReady();
    return;
  }
  if(message.type==="embed/error"){
    state.embedErrors.push({code:typeof message.code==="string"?message.code:"protocol",
      message:typeof message.message==="string"?message.message:"Aperture embed failed.",
      ...(typeof message.detail==="string"?{detail:message.detail}:{})});
    maybeReady();
  }
});
})()</script></body></html>`;
};

const make = Effect.gen(function* () {
  const connection = yield* ApertureConnection.ApertureConnection;
  const runtimeService = yield* ApertureRuntime.ApertureRuntime;
  const widgetStore = yield* ApertureWidgetStore.ApertureWidgetStore;
  const previewBrowser = yield* PreviewBrowser.PreviewBrowser;
  const browsers = yield* Semaphore.make(2);
  const services = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >();
  const noSandbox = PreviewBrowserHost.sandboxDisabled(yield* HostProcess.Environment);

  const preview = Effect.fn("AperturePreview.preview")(function* (input: AperturePreviewInput) {
    const width = Math.min(MAX_PREVIEW_WIDTH, Math.max(MIN_PREVIEW_WIDTH, Math.round(input.width)));
    const runtime = yield* runtimeService.getLatest.pipe(
      Effect.mapError(() =>
        previewError("runtime_unavailable", "The Aperture embed runtime could not be loaded."),
      ),
    );
    let widget:
      | { readonly id: string; readonly version: string; readonly code: string }
      | undefined;
    if (input.kind === "widget") {
      if (input.widget === undefined) {
        return yield* previewError(
          "widget_unavailable",
          "A widget id and version are required for preview.",
        );
      }
      const code = yield* widgetStore
        .module(input.widget)
        .pipe(
          Effect.mapError(() =>
            previewError("widget_unavailable", "The Aperture widget module could not be loaded."),
          ),
        );
      widget = { ...input.widget, code };
    }

    const html = yield* Effect.try({
      try: () =>
        previewHostDocument({
          kind: input.kind,
          ...(input.spec === undefined ? {} : { spec: input.spec }),
          ...(widget === undefined ? {} : { widget }),
          entity: input.entity,
          project: input.project,
          asOf: input.asOf,
          width,
          appearance: input.appearance,
          ...(input.vizTheme === undefined ? {} : { vizTheme: input.vizTheme }),
        }),
      catch: () =>
        previewError("render_failed", "Aperture preview inputs could not be serialized."),
    });

    const failedRequests: Array<{
      readonly method: string;
      readonly path: string;
      readonly status: number | null;
      readonly code: string | null;
    }> = [];
    const dataStatusObservations: PreviewDataStatus[] = [];
    const handleRequest: HeadlessChrome.HtmlRenderBrowserRequestHandler = Effect.fn(
      "AperturePreview.handleRequest",
    )((request: HeadlessChrome.HtmlRenderBrowserRequest) =>
      Effect.gen(function* () {
        const url = yield* Effect.try({
          try: () => new URL(request.url),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (url === null) {
          return jsonResponse(400, "Bad Request", {
            code: "bad_response",
            message: "Aperture preview request URL is invalid.",
          });
        }
        if (url.pathname === PREVIEW_RUNTIME_PATH && request.method === "GET") {
          return {
            status: 200,
            statusText: "OK",
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Security-Policy": APERTURE_RUNTIME_CONTENT_SECURITY_POLICY,
              "X-Content-Type-Options": "nosniff",
            },
            body: runtime.bytes,
          };
        }
        if (!url.pathname.startsWith(`${PREVIEW_BRIDGE_PREFIX}/`)) {
          return jsonResponse(404, "Not Found", {
            code: "not_found",
            message: "Aperture preview resource was not found.",
          });
        }
        const path = `${url.pathname.slice(PREVIEW_BRIDGE_PREFIX.length)}${url.search}`;
        if (request.method === "OPTIONS") {
          return {
            status: 204,
            statusText: "No Content",
            headers: {},
            body: new Uint8Array(),
          };
        }
        if (request.method !== "GET" && request.method !== "POST") {
          failedRequests.push({
            method: request.method,
            path,
            status: null,
            code: "policy_denied",
          });
          return jsonResponse(403, "Forbidden", {
            code: "policy_denied",
            message: "Aperture preview requests are read-only.",
          });
        }
        const body = request.postData ?? null;
        const dataQueryKind = previewDataQueryKind(request.method, path, body);
        const dataObservationIndex =
          dataQueryKind === null ? -1 : dataStatusObservations.push("unknown") - 1;
        const accept =
          Object.entries(request.headers).find(([name]) => name.toLowerCase() === "accept")?.[1] ??
          null;
        const policy = authorizeAperturePreviewRequest({
          entity: input.entity,
          project: input.project,
          asOf: input.asOf,
          method: request.method,
          path,
          body,
        });
        if (!policy.allowed) {
          failedRequests.push({ method: request.method, path, status: null, code: policy.code });
          return jsonResponse(403, "Forbidden", { code: policy.code, message: policy.message });
        }

        const upstream = yield* Effect.result(
          Effect.scoped(
            connection
              .request({
                method: request.method,
                path: policy.path,
                body: policy.body,
                accept,
              })
              .pipe(
                Effect.flatMap((response) =>
                  Effect.gen(function* () {
                    const contentLength = response.headers["content-length"];
                    if (contentLength !== undefined) {
                      const declaredBytes = Number(contentLength);
                      if (
                        !Number.isFinite(declaredBytes) ||
                        declaredBytes < 0 ||
                        declaredBytes > MAX_PREVIEW_RESPONSE_BYTES
                      ) {
                        return yield* Effect.fail(
                          connectionError(
                            "bad_response",
                            "Aperture preview response exceeds the size limit.",
                          ),
                        );
                      }
                    }
                    const accumulated = yield* response.stream.pipe(
                      Stream.mapError(() =>
                        connectionError("unreachable", "Aperture preview response stream failed."),
                      ),
                      Stream.runFoldEffect<
                        PreviewResponseBytesAccumulator,
                        Uint8Array<ArrayBufferLike>,
                        ApertureConnectionErrorType,
                        never
                      >(
                        () => ({ chunks: [], byteLength: 0 }),
                        (state, chunk) => {
                          const byteLength = state.byteLength + chunk.byteLength;
                          if (byteLength > MAX_PREVIEW_RESPONSE_BYTES) {
                            return Effect.fail(
                              connectionError(
                                "bad_response",
                                "Aperture preview response exceeds the size limit.",
                              ),
                            );
                          }
                          state.chunks.push(chunk);
                          return Effect.succeed({ chunks: state.chunks, byteLength });
                        },
                      ),
                    );
                    const bytes = new Uint8Array(accumulated.byteLength);
                    let offset = 0;
                    for (const chunk of accumulated.chunks) {
                      bytes.set(chunk, offset);
                      offset += chunk.byteLength;
                    }
                    return { response, bytes };
                  }),
                ),
              ),
          ),
        );
        if (upstream._tag === "Failure") {
          const error = upstream.failure;
          failedRequests.push({ method: request.method, path, status: null, code: error.code });
          const status =
            error.code === "unauthorized" ? 401 : error.code === "forbidden" ? 403 : 502;
          return jsonResponse(status, "Aperture Error", {
            code: error.code,
            message: error.message,
          });
        }
        const { response, bytes } = upstream.success;
        if (response.status < 200 || response.status >= 300) {
          failedRequests.push({
            method: request.method,
            path,
            status: response.status,
            code: null,
          });
        }
        if (dataQueryKind !== null && dataObservationIndex !== -1) {
          dataStatusObservations[dataObservationIndex] = inspectAperturePreviewDataResponse({
            kind: dataQueryKind,
            status: response.status,
            contentType: response.headers["content-type"],
            bytes,
          });
        }
        return {
          status: response.status,
          statusText: `HTTP ${response.status}`,
          headers: {
            ...(response.headers["content-type"] === undefined
              ? {}
              : { "Content-Type": response.headers["content-type"] }),
            ...(response.headers["cache-control"] === undefined
              ? {}
              : { "Cache-Control": response.headers["cache-control"] }),
          },
          body: bytes,
        };
      }),
    );

    const executable = yield* previewBrowser.executable.pipe(
      Effect.mapError(() =>
        previewError("browser_unavailable", "The headless preview browser is unavailable."),
      ),
    );
    const capture = yield* browsers.withPermits(1)(
      HeadlessChrome.captureHtmlScreenshotWithRequests({
        executable,
        noSandbox,
        html,
        width,
        waitExpression: CAPTURE_READY_EXPRESSION,
        contentHeightExpression: CAPTURE_HEIGHT_EXPRESSION,
        requestHandler: handleRequest,
      }).pipe(
        Effect.provideContext(services),
        Effect.mapError((error) =>
          previewError(
            error.reason.includes("within 20 seconds") ? "timeout" : "render_failed",
            error.message,
          ),
        ),
      ),
    );
    const hostState = decodePreviewHostState(capture.pageState);
    if (Option.isNone(hostState)) {
      return yield* previewError(
        "render_failed",
        "The Aperture preview host returned invalid state.",
      );
    }
    return {
      png: capture.png,
      width,
      // Measured when the screenshot was taken, so it matches the PNG rather than the readiness snapshot.
      contentHeight: capture.contentHeight,
      capturedHeight: capture.capturedHeight,
      consoleMessages: capture.consoleMessages.map((message) => message.text),
      embedErrors: hostState.value.embedErrors.map(({ code, message, detail }) => ({
        code,
        message,
        ...(detail === undefined ? {} : { detail }),
      })),
      failedRequests,
      runtimeVersion: runtime.version,
      dataStatus: resolveAperturePreviewDataStatus(dataStatusObservations),
    } satisfies AperturePreviewResult;
  });

  return AperturePreview.of({ preview });
});

export const layer = Layer.effect(AperturePreview, make);
