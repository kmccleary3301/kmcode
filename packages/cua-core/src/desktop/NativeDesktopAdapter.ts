/**
 * Stage 1 Native Desktop adapter for `@trycua/cua-driver@0.91.1` (dynamically loaded).
 * Enforces frame-bounds validation, semantic fingerprint checks, 4-state mapping, forbidden routes, and egress locking.
 */

import {
  CuaEgressGate,
  deliveredOutcome,
  dispatchWithAbortGuard,
  isBlockedApprovalUrl,
  normalizeElementName,
  normalizeElementRole,
  partialOutcome,
  refusedOutcome,
  unknownOutcome,
  transformCoordinatePoint,
  validateTargetRef,
  type CoordinateTransformResult,
  type CuaActionOutcome,
  type CuaCoordinateSpace,
  type CuaCoordinateUnit,
  type CuaDispatchContext,
  type CuaPoint,
  type CuaRawEvidence,
  type CuaRefusalCode,
  type CuaRefusedOutcome,
  type CuaTargetRef,
  type ElementFingerprint,
} from "../contract.ts";

export type CuaDriverActionEffectName =
  | "confirmed"
  | "partial"
  | "refused"
  | "suspected_noop"
  | "unverifiable";

/**
 * `@trycua/cua-driver@0.91.1` emits numeric enum values (`0..4`) on typed
 * `ActionResult.effect` and lowercase strings in `structuredJson`.
 */
export type CuaDriverActionEffect = 0 | 1 | 2 | 3 | 4 | CuaDriverActionEffectName;

export interface CuaDriverActionError {
  readonly code: string;
  readonly hint?: string | undefined;
}

export interface CuaDriverActionResult {
  readonly effect: CuaDriverActionEffect;
  readonly route?: unknown;
  readonly summary?: string | undefined;
  readonly error?: CuaDriverActionError | undefined;
  readonly nextStep?: string | undefined;
}

export interface CuaDriverImageContent {
  readonly mimeType: string;
  readonly dataBase64?: string | undefined;
  readonly data?: string | Uint8Array | undefined;
  readonly base64?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

function extractImageBase64(image: CuaDriverImageContent | undefined): string | undefined {
  if (image === undefined) return undefined;
  if (typeof image.dataBase64 === "string" && image.dataBase64.length > 0) {
    return image.dataBase64;
  }
  if (typeof image.base64 === "string" && image.base64.length > 0) {
    return image.base64;
  }
  if (typeof image.data === "string" && image.data.length > 0) {
    return image.data;
  }
  if (image.data instanceof Uint8Array && image.data.byteLength > 0) {
    return Buffer.from(image.data).toString("base64");
  }
  return undefined;
}

export interface CuaDriverToolResult {
  readonly text: string;
  readonly images?: ReadonlyArray<CuaDriverImageContent> | undefined;
  readonly structuredJson?: string | undefined;
  readonly isError?: boolean | undefined;
  readonly errorCode?: string | undefined;
  readonly action?: CuaDriverActionResult | undefined;
  readonly degraded?: boolean | undefined;
  readonly rawJson?: string | undefined;
}

export interface CuaDriverWindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CuaDriverAppInfo {
  readonly pid: number;
  readonly name: string;
  readonly running: boolean;
  readonly active: boolean;
  readonly bundleId?: string | undefined;
  readonly launchPath?: string | undefined;
  readonly kind?: string | undefined;
}

export interface CuaDriverWindowInfo {
  readonly windowId: bigint;
  readonly pid?: number | undefined;
  readonly appName: string;
  readonly title: string;
  readonly bounds: CuaDriverWindowBounds;
  readonly isOnScreen: boolean;
  readonly zIndex?: bigint | undefined;
  readonly layer?: number | undefined;
  readonly minimized?: boolean | undefined;
  readonly currentSpaceId?: bigint | undefined;
  readonly onCurrentSpace?: boolean | undefined;
  readonly spaceIds?: ReadonlyArray<bigint> | undefined;
  readonly kind?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly url?: string | undefined;
  readonly elevated?: boolean | undefined;
}

export interface CuaDriverElementFrame {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface CuaDriverWindowElement {
  readonly elementIndex: bigint;
  readonly role: string;
  readonly depth: number;
  readonly elementToken?: string | undefined;
  readonly automationId?: string | undefined;
  readonly label?: string | undefined;
  readonly value?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly isPassword?: boolean | undefined;
  readonly url?: string | undefined;
  readonly frame?: CuaDriverElementFrame | undefined;
}

export interface CuaDriverWindowStateOutput {
  readonly pid: number;
  readonly windowId: bigint;
  readonly snapshotId?: string | undefined;
  readonly rootId?: string | undefined;
  readonly appName?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly windowTitle?: string | undefined;
  readonly url?: string | undefined;
  readonly elevated?: boolean | undefined;
  readonly treeMarkdown?: string | undefined;
  readonly elements?: ReadonlyArray<CuaDriverWindowElement> | undefined;
  readonly screenshotWidth?: number | undefined;
  readonly screenshotHeight?: number | undefined;
  readonly screenshotScale?: number | undefined;
  readonly screenshotMimeType?: string | undefined;
  readonly screenshotFilePath?: string | undefined;
  readonly windowBounds?: CuaDriverWindowBounds | undefined;
  readonly images?: ReadonlyArray<CuaDriverImageContent> | undefined;
}

export interface CuaDriverListAppsOutput {
  readonly apps: ReadonlyArray<CuaDriverAppInfo>;
}

export interface CuaDriverListWindowsOutput {
  readonly windows: ReadonlyArray<CuaDriverWindowInfo>;
}

export interface CuaDriverAsyncOptions {
  readonly signal: AbortSignal;
}

/**
 * Matches `@trycua/cua-driver`'s `CaptureFilter` record for excluding host
 * overlay/HUD/preview windows from ScreenCaptureKit captures (since macOS
 * `NSWindowSharingNone` / Electron `setContentProtection(true)` does not stop
 * ScreenCaptureKit from capturing protected windows).
 */
export interface CuaDriverCaptureFilter {
  readonly excludeBundleIds: ReadonlyArray<string>;
  readonly excludePids: ReadonlyArray<number>;
  readonly includeWindowIds: ReadonlyArray<bigint>;
  readonly includeMenuBar: boolean;
}

export interface CuaDriverCaptureFilterInput {
  readonly excludeBundleIds?: ReadonlyArray<string> | undefined;
  readonly excludePids?: ReadonlyArray<number> | undefined;
  readonly includeWindowIds?: ReadonlyArray<bigint> | undefined;
  readonly includeMenuBar?: boolean | undefined;
}

export function normalizeCaptureFilter(
  filter: CuaDriverCaptureFilterInput | undefined,
): CuaDriverCaptureFilter | undefined {
  if (filter === undefined) return undefined;
  const excludeBundleIds = Array.from(
    new Set((filter.excludeBundleIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0)),
  );
  const excludePids = Array.from(
    new Set(
      (filter.excludePids ?? []).filter(
        (pid) => typeof pid === "number" && Number.isInteger(pid) && pid > 0,
      ),
    ),
  );
  const includeWindowIds = Array.from(new Set(filter.includeWindowIds ?? []));
  const includeMenuBar = filter.includeMenuBar ?? true;
  if (
    excludeBundleIds.length === 0 &&
    excludePids.length === 0 &&
    includeWindowIds.length === 0 &&
    includeMenuBar === true
  ) {
    return undefined;
  }
  return {
    excludeBundleIds,
    excludePids,
    includeWindowIds,
    includeMenuBar,
  };
}

export function mergeCaptureFilters(
  base: CuaDriverCaptureFilterInput | undefined,
  override: CuaDriverCaptureFilterInput | undefined,
): CuaDriverCaptureFilter | undefined {
  if (base === undefined && override === undefined) return undefined;
  return normalizeCaptureFilter({
    excludeBundleIds: [...(base?.excludeBundleIds ?? []), ...(override?.excludeBundleIds ?? [])],
    excludePids: [...(base?.excludePids ?? []), ...(override?.excludePids ?? [])],
    includeWindowIds: [...(base?.includeWindowIds ?? []), ...(override?.includeWindowIds ?? [])],
    includeMenuBar: override?.includeMenuBar ?? base?.includeMenuBar ?? true,
  });
}

export interface CuaDriverLike {
  callTool(
    name: string,
    argumentsJson: string,
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverToolResult>;
  listApps(
    input: { readonly session?: string | undefined },
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverListAppsOutput>;
  listWindows(
    input: { readonly pid?: number | undefined; readonly session?: string | undefined },
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverListWindowsOutput>;
  getWindowState(
    input: {
      readonly pid: number;
      readonly windowId: bigint;
      readonly session?: string | undefined;
      readonly includeAccessibilityTree?: boolean | undefined;
      readonly includeScreenshot?: boolean | undefined;
      readonly treeFormat?: string | undefined;
    },
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverWindowStateOutput>;
  getWindowStateFiltered?(
    input: {
      readonly pid: number;
      readonly windowId: bigint;
      readonly session?: string | undefined;
      readonly includeAccessibilityTree?: boolean | undefined;
      readonly includeScreenshot?: boolean | undefined;
      readonly treeFormat?: string | undefined;
    },
    filter: CuaDriverCaptureFilter,
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverWindowStateOutput>;
  getDesktopState(
    input: {
      readonly session?: string | undefined;
      readonly maxImageDimension?: number | undefined;
    },
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverToolResult>;
  getDesktopStateFiltered?(
    input: {
      readonly session?: string | undefined;
      readonly maxImageDimension?: number | undefined;
    },
    filter: CuaDriverCaptureFilter,
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverToolResult>;
  click(
    input: Record<string, unknown>,
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverActionResult>;
  typeText(
    input: Record<string, unknown>,
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverToolResult>;
  pressKey(
    input: Record<string, unknown>,
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverToolResult>;
  invokeMenu(
    input: Record<string, unknown>,
    asyncOpts?: CuaDriverAsyncOptions,
  ): Promise<CuaDriverToolResult>;
  shutdown?(asyncOpts?: CuaDriverAsyncOptions): Promise<void>;
  uniffiDestroy?(): void;
}

export interface CuaDriverModuleFactories {
  readonly ActionTarget?: {
    readonly Window?: {
      new (inner: { readonly pid: number; readonly windowId: bigint }): unknown;
    };
    readonly Desktop?: {
      new (inner: { readonly displayId?: bigint | undefined }): unknown;
    };
  };
  readonly ClickPosition?: {
    readonly Coordinates?: { new (inner: { readonly x: number; readonly y: number }): unknown };
    readonly Element?: { new (inner: { readonly elementToken: string }): unknown };
  };
}

export interface LoadedCuaDriverModule extends CuaDriverModuleFactories {
  readonly CuaDriver: {
    create(options?: { readonly embedded?: boolean | undefined }): CuaDriverLike;
  };
}

const ASAR_ARCHIVE_SEGMENT_RE = /(^|[\\/])([^\\/]+\.asar)([\\/].*)$/iu;
const UBJS_ASAR_PATCHED_SYMBOL = Symbol.for("@kmcode/cua-core.ubjsAsarResolvePatched");

/**
 * Rewrites an Electron virtual `.asar` file path to its physical `.asar.unpacked`
 * sibling when the unpacked file exists on disk (required by OS dynamic loaders
 * such as Windows `LoadLibraryW` and POSIX `dlopen`).
 */
export function rewriteAsarPathToUnpacked(
  filePath: string,
  existsSync?: (candidatePath: string) => boolean,
): string {
  if (/\.asar\.unpacked([\\/]|$)/iu.test(filePath)) {
    return filePath;
  }
  const match = ASAR_ARCHIVE_SEGMENT_RE.exec(filePath);
  if (match === null) {
    return filePath;
  }
  const unpacked = `${filePath.slice(0, match.index)}${match[1]}${match[2]}.unpacked${match[3]}`;
  if (existsSync === undefined || existsSync(unpacked)) {
    return unpacked;
  }
  return filePath;
}

/**
 * Patches `@ubjs/node`'s CJS `resolveLibPath` export in-place before ESM
 * imports `@trycua/cua-driver`, so native `.dll` / `.dylib` / `.so` / `.node`
 * binaries resolved inside Electron's virtual `app.asar` are redirected to their
 * physical `app.asar.unpacked` siblings with zero extra unpacked JS files.
 */
async function installUbjsAsarUnpackedResolver(specifier: string): Promise<void> {
  try {
    const [NodeFS, NodeModule, NodePath, NodeURL] = await Promise.all([
      import("node:fs"),
      import("node:module"),
      import("node:path"),
      import("node:url"),
    ]);

    const searchDirs: Array<string> = [];
    const directCandidates: Array<string> = [];

    if (specifier.startsWith("file://")) {
      const asPath = NodeURL.fileURLToPath(specifier);
      directCandidates.push(asPath);
      searchDirs.push(NodePath.dirname(asPath));
    } else if (NodePath.isAbsolute(specifier)) {
      directCandidates.push(specifier, NodePath.join(specifier, "dist", "index.js"));
      searchDirs.push(specifier, NodePath.dirname(specifier));
    }

    // Prioritize the active module / entry directory first so packaged Electron
    // `app.asar` workers patch their own bundled `@ubjs/node` copy before any
    // ancestor workspace or Electron binary `resourcesPath`.
    const entryArg = process.argv[1];
    if (typeof entryArg === "string" && entryArg.length > 0) {
      searchDirs.push(NodePath.dirname(NodePath.resolve(entryArg)));
    }

    const resourcesPath = (process as unknown as { readonly resourcesPath?: unknown })
      .resourcesPath;
    if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
      directCandidates.push(
        NodePath.join(
          resourcesPath,
          "app.asar",
          "node_modules",
          "@trycua",
          "cua-driver",
          "dist",
          "index.js",
        ),
        NodePath.join(
          resourcesPath,
          "app.asar.unpacked",
          "node_modules",
          "@trycua",
          "cua-driver",
          "dist",
          "index.js",
        ),
      );
    }

    searchDirs.push(process.cwd());

    const findDriverEntry = (): string | undefined => {
      for (const candidate of directCandidates) {
        try {
          if (NodeFS.existsSync(candidate) && NodeFS.statSync(candidate).isFile()) {
            return candidate;
          }
        } catch {
          // Ignore invalid candidate paths.
        }
      }
      const visited = new Set<string>();
      for (const startDir of searchDirs) {
        let dir = NodePath.resolve(startDir);
        while (!visited.has(dir)) {
          visited.add(dir);
          const candidate = NodePath.join(
            dir,
            "node_modules",
            "@trycua",
            "cua-driver",
            "dist",
            "index.js",
          );
          try {
            if (NodeFS.existsSync(candidate)) {
              return candidate;
            }
          } catch {
            // Ignore unreadable parent directories.
          }
          const parent = NodePath.dirname(dir);
          if (parent === dir) break;
          dir = parent;
        }
      }
      return undefined;
    };

    const driverEntry = findDriverEntry();
    if (driverEntry === undefined) return;

    let requireAnchor = driverEntry;
    try {
      requireAnchor = NodeFS.realpathSync(driverEntry);
    } catch {
      // Virtual Electron `.asar` paths may not resolve via realpathSync; keep original anchor.
    }

    const driverRequire = NodeModule.createRequire(requireAnchor);
    const resolveLibMod = driverRequire("@ubjs/node/typescript/dist/resolve-lib.js") as {
      resolveLibPath?: (opts: unknown) => string;
      [UBJS_ASAR_PATCHED_SYMBOL]?: boolean;
    };
    if (
      typeof resolveLibMod?.resolveLibPath !== "function" ||
      resolveLibMod[UBJS_ASAR_PATCHED_SYMBOL] === true
    ) {
      return;
    }

    const origResolveLibPath = resolveLibMod.resolveLibPath;
    resolveLibMod.resolveLibPath = (opts: unknown): string => {
      try {
        return rewriteAsarPathToUnpacked(origResolveLibPath(opts), NodeFS.existsSync);
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "attempted" in error &&
          Array.isArray((error as { readonly attempted?: unknown }).attempted)
        ) {
          for (const attempted of (error as { readonly attempted: ReadonlyArray<unknown> })
            .attempted) {
            if (typeof attempted !== "string") continue;
            const unpacked = rewriteAsarPathToUnpacked(attempted, NodeFS.existsSync);
            if (unpacked !== attempted && NodeFS.existsSync(unpacked)) {
              return unpacked;
            }
          }
        }
        throw error;
      }
    };
    resolveLibMod[UBJS_ASAR_PATCHED_SYMBOL] = true;
  } catch {
    // Best-effort ASAR unpacked redirection; non-Node or custom mock loaders continue normally.
  }
}

export async function loadCuaDriverModule(
  specifier = "@trycua/cua-driver",
): Promise<LoadedCuaDriverModule> {
  await installUbjsAsarUnpackedResolver(specifier);
  const loaded: unknown = await import(/* @vite-ignore */ specifier);
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    !("CuaDriver" in loaded) ||
    typeof (loaded as { CuaDriver?: { create?: unknown } }).CuaDriver?.create !== "function"
  ) {
    throw new Error(`Module "${specifier}" does not export CuaDriver.create()`);
  }
  return loaded as LoadedCuaDriverModule;
}

export const FORBIDDEN_DESKTOP_ROUTES = [
  "windows_elevated_install_task",
  "windows_elevated_logon_task",
  "uac_elevation",
  "run_as_admin",
  "macos_electron_inspector_drag",
  "electron_inspector_drag",
] as const;

export type ForbiddenDesktopRoute = (typeof FORBIDDEN_DESKTOP_ROUTES)[number];

const FORBIDDEN_ROUTE_SET: ReadonlySet<string> = new Set(FORBIDDEN_DESKTOP_ROUTES);

const FORBIDDEN_BUNDLE_IDS: ReadonlySet<string> = new Set([
  "com.stripe.link",
  "com.apple.securityagent",
  "com.apple.coreservices.uiagent",
  "com.apple.authenticationservices.agent",
]);

const FORBIDDEN_APP_NAMES: ReadonlySet<string> = new Set([
  "securityagent",
  "coreservicesuiagent",
  "authenticationservicesagent",
  "credentialuibroker.exe",
  "credentialuibroker",
  "consent.exe",
]);

const LINK_TITLE_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:app|login|auth|checkout|checkout-tree)\.link\.com\b/iu,
  /\blink\.com\/(?:verify|activity\/approve)\b/iu,
  /\b(?:app\.)?onelink\.com\b/iu,
  /\bapprove\s+spend\s+request\b/iu,
  /\blink\s+agent\s+wallet\b/iu,
];

export interface DesktopPermissionPreflight {
  readonly responsibleBundleId?: string | undefined;
  readonly responsibleExecutable?: string | undefined;
  readonly responsiblePid?: number | undefined;
  readonly accessibility: boolean | null;
  readonly screenRecording: boolean | null;
  readonly secureEventInputEnabled?: boolean | undefined;
  readonly x11: boolean | null;
  readonly wayland: boolean | null;
  readonly atspi: boolean | null;
  readonly rawText: string;
  readonly rawStructured?: Readonly<Record<string, unknown>> | undefined;
}

export interface DesktopObservedElement {
  readonly opaqueRef: string;
  readonly elementIndex: bigint;
  readonly rootId: string;
  readonly fingerprint: ElementFingerprint;
  readonly isPassword: boolean;
  readonly url?: string | undefined;
  readonly frame?: CuaDriverWindowBounds | undefined;
}

export interface DesktopWindowObservation {
  readonly targetRef: CuaTargetRef;
  readonly pid: number;
  readonly windowId: bigint;
  readonly rootId: string;
  readonly appName?: string | undefined;
  readonly windowTitle?: string | undefined;
  readonly isFrontmost?: boolean | undefined;
  readonly elements: ReadonlyArray<DesktopObservedElement>;
  readonly coordinateSpace?: CuaCoordinateSpace | undefined;
  /** Why the observation may not match what the window would show now. */
  readonly warning?: string | undefined;
  readonly evidence: CuaRawEvidence;
}

/** Scrolls by logical pixels, right and down if positive, at an element, a point, or the middle. */
export interface DesktopScroll {
  readonly deltaX?: number | undefined;
  readonly deltaY?: number | undefined;
  readonly point?: CuaPoint | undefined;
  readonly unit?: CuaCoordinateUnit | undefined;
}

/** `point` is in logical units from the window's top left corner. Resolves to whether it was sent. */
export type DesktopScrollWindow = (scroll: {
  readonly windowId: bigint;
  readonly point: CuaPoint;
  readonly deltaX: number;
  readonly deltaY: number;
}) => Promise<boolean>;

export interface DesktopLaunch {
  /** The app's name, or the path of its bundle. */
  readonly name?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly urls?: ReadonlyArray<string> | undefined;
  readonly args?: ReadonlyArray<string> | undefined;
  readonly newInstance?: boolean | undefined;
}

export interface DesktopLaunchedApp {
  readonly pid: number;
  readonly appName?: string | undefined;
  readonly bundleId?: string | undefined;
  /** Whether the app is the one the user is working in now. */
  readonly active: boolean;
  readonly windows: ReadonlyArray<{
    readonly windowId: string;
    readonly title: string;
    readonly isOnScreen: boolean;
  }>;
}

export interface DesktopObservation {
  readonly targetRef: CuaTargetRef;
  readonly coordinateSpace: CuaCoordinateSpace;
  readonly evidence: CuaRawEvidence;
}

export interface NativeDesktopAdapterOptions {
  readonly driver: CuaDriverLike;
  readonly hostId?: string | undefined;
  readonly session?: string | undefined;
  readonly egressGate?: CuaEgressGate | undefined;
  readonly moduleFactories?: CuaDriverModuleFactories | undefined;
  readonly captureFilter?: CuaDriverCaptureFilterInput | undefined;
  /** Sends wheel events to a window that the driver's own scroll would not reach. */
  readonly scrollWindow?: DesktopScrollWindow | undefined;
}

export function normalizeNativeEffect(
  effect: CuaDriverActionEffect | string | undefined,
): CuaDriverActionEffectName | undefined {
  if (effect === 0 || effect === "confirmed") return "confirmed";
  if (effect === 1 || effect === "partial") return "partial";
  if (effect === 2 || effect === "unverifiable") return "unverifiable";
  if (effect === 3 || effect === "suspected_noop") return "suspected_noop";
  if (effect === 4 || effect === "refused") return "refused";
  return undefined;
}

function mapNativeErrorCode(code: string | undefined): CuaRefusalCode {
  if (code === undefined) return "native_refused";
  const lower = code.toLowerCase();
  if (lower.includes("background_unavailable")) return "background_unavailable";
  if (
    lower.includes("screenshot_context_missing") ||
    lower.includes("window_never_read") ||
    lower.includes("desktop_never_read")
  ) {
    return "missing_coordinate_frame";
  }
  if (lower.includes("permission") || lower.includes("tcc") || lower.includes("denied")) {
    return "permission_denied";
  }
  if (lower.includes("invalid_element_token") || lower.includes("stale")) {
    return "stale_observation_revision";
  }
  if (
    lower.includes("window_not_found") ||
    lower.includes("window_pid_mismatch") ||
    lower.includes("not_found")
  ) {
    return "target_not_found";
  }
  if (lower.includes("out_of_bounds") || lower.includes("coordinate")) {
    return "out_of_bounds";
  }
  return "native_refused";
}

function mapThrownDriverToolError<TData = unknown>(
  error: unknown,
): CuaActionOutcome<TData> | undefined {
  if (typeof error !== "object" || error === null || !("inner" in error)) {
    return undefined;
  }
  const tag = "tag" in error ? (error as { readonly tag?: unknown }).tag : undefined;
  if (tag !== "Tool" && tag !== "InvalidArguments") {
    return undefined;
  }
  const inner = (error as { readonly inner?: unknown }).inner;
  if (typeof inner !== "object" || inner === null) {
    return undefined;
  }
  const rec = inner as Record<string, unknown>;
  const errorCode = typeof rec["errorCode"] === "string" ? rec["errorCode"] : undefined;
  const message = typeof rec["message"] === "string" ? rec["message"] : undefined;
  if (errorCode === undefined && message === undefined) {
    return undefined;
  }
  if (tag === "InvalidArguments") {
    return refusedOutcome("invalid_argument", message ?? "Invalid native driver arguments", {
      nativeStatus: "refused",
      nativeCode: errorCode,
    });
  }
  return refusedOutcome(
    mapNativeErrorCode(errorCode),
    message ?? `Native driver tool error: ${errorCode ?? "unknown"}`,
    {
      nativeStatus: "refused",
      nativeCode: errorCode,
    },
  );
}

export function mapNativeEffectToOutcome<TData = unknown>(input: {
  readonly effect: CuaDriverActionEffect | string | undefined;
  readonly errorCode?: string | undefined;
  readonly summary?: string | undefined;
  readonly hint?: string | undefined;
  readonly data?: TData | undefined;
}): CuaActionOutcome<TData> {
  const normalized = normalizeNativeEffect(input.effect);
  const message =
    input.summary ??
    input.hint ??
    (input.errorCode !== undefined
      ? `Native driver status: ${input.errorCode}`
      : "Native action completed");

  switch (normalized) {
    case "confirmed":
      return deliveredOutcome({
        data: input.data,
        message,
        nativeStatus: "confirmed",
        nativeCode: input.errorCode,
      });
    case "partial":
      return partialOutcome(message, {
        data: input.data,
        nativeStatus: "partial",
        nativeCode: input.errorCode,
      });
    case "refused":
      return refusedOutcome(mapNativeErrorCode(input.errorCode), message, {
        nativeStatus: "refused",
        nativeCode: input.errorCode,
      });
    case "suspected_noop":
      return unknownOutcome("suspected_noop", message, {
        nativeStatus: "suspected_noop",
        nativeCode: input.errorCode,
      });
    case "unverifiable":
      return unknownOutcome("unverifiable", message, {
        nativeStatus: "unverifiable",
        nativeCode: input.errorCode,
      });
    default:
      return unknownOutcome(
        "unverifiable",
        `Unrecognized native driver effect: ${String(input.effect)}`,
        {
          nativeStatus: String(input.effect ?? "unknown"),
          nativeCode: input.errorCode,
        },
      );
  }
}

function parseJsonRecord(json: string | undefined): Record<string, unknown> | undefined {
  if (json === undefined || json.trim().length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function readOptionalBoolean(
  record: Readonly<Record<string, unknown>> | undefined,
  key: string,
): boolean | null {
  if (record === undefined) return null;
  const value = record[key];
  return typeof value === "boolean" ? value : null;
}

function readOptionalString(
  record: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | undefined {
  if (record === undefined) return undefined;
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readOptionalNumber(
  record: Readonly<Record<string, unknown>> | undefined,
  key: string,
): number | undefined {
  if (record === undefined) return undefined;
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function checkForbiddenWindowTarget(windowMeta: {
  readonly appName?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly title?: string | undefined;
  readonly url?: string | undefined;
  readonly elevated?: boolean | undefined;
}): CuaRefusedOutcome | undefined {
  if (windowMeta.elevated === true) {
    return refusedOutcome(
      "forbidden_route",
      "Refused interaction with elevated/UAC window (Windows uiAccess / elevation is permanently out of scope)",
      { details: { route: "uac_elevation", appName: windowMeta.appName ?? null } },
    );
  }

  const bundleId = windowMeta.bundleId?.toLowerCase();
  if (bundleId !== undefined && FORBIDDEN_BUNDLE_IDS.has(bundleId)) {
    return refusedOutcome(
      bundleId === "com.stripe.link" ? "blocked_origin" : "forbidden_route",
      `Refused interaction with protected system/payment application "${windowMeta.bundleId}"`,
      { details: { bundleId: windowMeta.bundleId } },
    );
  }

  const appName = windowMeta.appName?.toLowerCase();
  if (appName !== undefined && FORBIDDEN_APP_NAMES.has(appName)) {
    return refusedOutcome(
      "forbidden_route",
      `Refused interaction with OS authentication/elevation surface "${windowMeta.appName}"`,
      { details: { appName: windowMeta.appName } },
    );
  }

  if (windowMeta.url !== undefined && isBlockedApprovalUrl(windowMeta.url)) {
    return refusedOutcome(
      "blocked_origin",
      `Refused desktop interaction targeting blocked Stripe Link approval URL: ${windowMeta.url}`,
      { details: { url: windowMeta.url } },
    );
  }

  if (windowMeta.title !== undefined) {
    for (const pattern of LINK_TITLE_PATTERNS) {
      if (pattern.test(windowMeta.title)) {
        return refusedOutcome(
          "blocked_origin",
          `Refused desktop interaction targeting Stripe Link approval window: "${windowMeta.title}"`,
          { details: { title: windowMeta.title } },
        );
      }
    }
  }

  return undefined;
}

function parseLaunchedApp(json: string | undefined): DesktopLaunchedApp | undefined {
  const launched = parseJsonRecord(json);
  const pid = readOptionalNumber(launched, "pid");
  if (launched === undefined || pid === undefined) return undefined;
  const windows = Array.isArray(launched["windows"])
    ? (launched["windows"] as ReadonlyArray<Record<string, unknown>>)
    : [];
  return {
    pid,
    appName: readOptionalString(launched, "name"),
    bundleId: readOptionalString(launched, "bundle_id"),
    active: launched["active"] === true,
    windows: windows.map((window) => ({
      windowId: String(window["window_id"]),
      title: readOptionalString(window, "title") ?? "",
      isOnScreen: window["is_on_screen"] === true,
    })),
  };
}

const MAX_SCROLL_DELTA = 20_000;
/** What browsers scroll for one notch of a mouse wheel. */
const WHEEL_NOTCH_PIXELS = 100;
const MAX_WHEEL_NOTCHES = 50;

interface TrackedWindowState {
  readonly pid: number;
  readonly windowId: bigint;
  readonly targetId: string;
  readonly observationRevision: number;
  readonly rootId: string;
  readonly appName?: string | undefined;
  readonly bundleId?: string | undefined;
  readonly windowTitle?: string | undefined;
  readonly url?: string | undefined;
  readonly elevated?: boolean | undefined;
  readonly coordinateSpace?: CuaCoordinateSpace | undefined;
  readonly elementsByRef: ReadonlyMap<string, DesktopObservedElement>;
}

function windowTargetKey(pid: number, windowId: bigint): string {
  return `window:${pid}:${windowId.toString()}`;
}

export class NativeDesktopAdapter {
  readonly hostId: string;
  readonly session: string | undefined;
  readonly egressGate: CuaEgressGate;

  private readonly driver: CuaDriverLike;
  private readonly moduleFactories: CuaDriverModuleFactories | undefined;
  private readonly defaultCaptureFilter: CuaDriverCaptureFilter | undefined;
  private readonly scrollWindow: DesktopScrollWindow | undefined;

  private controlGeneration = 1;
  private observationRevision = 0;
  private desktopCoordinateSpace: CuaCoordinateSpace | undefined;
  private readonly trackedWindows = new Map<string, TrackedWindowState>();

  constructor(options: NativeDesktopAdapterOptions) {
    this.driver = options.driver;
    this.hostId = options.hostId ?? "desktop-local";
    this.session = options.session;
    this.egressGate = options.egressGate ?? new CuaEgressGate();
    this.moduleFactories = options.moduleFactories;
    this.defaultCaptureFilter = normalizeCaptureFilter(options.captureFilter);
    this.scrollWindow = options.scrollWindow;
  }

  static async fromPackage(options?: {
    readonly specifier?: string | undefined;
    readonly embedded?: boolean | undefined;
    readonly hostId?: string | undefined;
    readonly session?: string | undefined;
    readonly egressGate?: CuaEgressGate | undefined;
    readonly captureFilter?: CuaDriverCaptureFilterInput | undefined;
  }): Promise<NativeDesktopAdapter> {
    const mod = await loadCuaDriverModule(options?.specifier ?? "@trycua/cua-driver");
    const driver = mod.CuaDriver.create({ embedded: options?.embedded ?? true });
    return new NativeDesktopAdapter({
      driver,
      hostId: options?.hostId,
      session: options?.session,
      egressGate: options?.egressGate,
      moduleFactories: mod,
      captureFilter: options?.captureFilter,
    });
  }

  getCaptureFilter(): CuaDriverCaptureFilter | undefined {
    return this.defaultCaptureFilter;
  }

  getControlGeneration(): number {
    return this.controlGeneration;
  }

  getObservationRevision(): number {
    return this.observationRevision;
  }

  beginHumanTakeover(options?: { readonly sensitive?: boolean | undefined }): number {
    this.controlGeneration += 1;
    if (options?.sensitive === true) {
      this.egressGate.enterSensitive("human_takeover");
    }
    return this.controlGeneration;
  }

  endHumanTakeover(): number {
    this.egressGate.exitSensitive("human_takeover");
    this.controlGeneration += 1;
    return this.controlGeneration;
  }

  /**
   * Explicitly refuses forbidden Stage 1 desktop routes (elevated Windows
   * install/logon tasks, macOS Electron inspector-drag, Link approval routes).
   */
  guardRoute(route: string, targetUrl?: string): CuaRefusedOutcome | undefined {
    if (FORBIDDEN_ROUTE_SET.has(route.toLowerCase())) {
      return refusedOutcome(
        "forbidden_route",
        `Desktop route "${route}" is permanently forbidden by KMCode policy`,
        { details: { route } },
      );
    }
    if (targetUrl !== undefined && isBlockedApprovalUrl(targetUrl)) {
      return refusedOutcome(
        "blocked_origin",
        `Desktop route "${route}" cannot target blocked Stripe Link approval URL: ${targetUrl}`,
        { details: { route, targetUrl } },
      );
    }
    return undefined;
  }

  /**
   * Read-only OS permission preflight via `check_permissions` (never pops
   * surprise macOS TCC or OS dialogs).
   */
  async checkPermissions(signal?: AbortSignal): Promise<DesktopPermissionPreflight> {
    const result = await this.driver.callTool(
      "check_permissions",
      "{}",
      signal !== undefined ? { signal } : undefined,
    );
    const structured = parseJsonRecord(result.structuredJson);
    const source =
      structured !== undefined &&
      typeof structured["source"] === "object" &&
      structured["source"] !== null &&
      !Array.isArray(structured["source"])
        ? (structured["source"] as Record<string, unknown>)
        : undefined;
    const linux =
      structured !== undefined &&
      typeof structured["linux"] === "object" &&
      structured["linux"] !== null &&
      !Array.isArray(structured["linux"])
        ? (structured["linux"] as Record<string, unknown>)
        : undefined;

    const responsibleBundleId =
      readOptionalString(source, "responsible_bundle_id") ??
      readOptionalString(structured, "responsible_bundle_id") ??
      readOptionalString(source, "host_bundle_id");
    const responsibleExecutable = readOptionalString(source, "responsible_executable");
    const responsiblePid = readOptionalNumber(source, "responsible_pid");
    const secureEventInputEnabled = readOptionalBoolean(structured, "secure_event_input_enabled");

    return {
      ...(responsibleBundleId !== undefined ? { responsibleBundleId } : {}),
      ...(responsibleExecutable !== undefined ? { responsibleExecutable } : {}),
      ...(responsiblePid !== undefined ? { responsiblePid } : {}),
      accessibility: readOptionalBoolean(structured, "accessibility"),
      screenRecording: readOptionalBoolean(structured, "screen_recording"),
      ...(secureEventInputEnabled !== null ? { secureEventInputEnabled } : {}),
      x11: readOptionalBoolean(structured, "x11") ?? readOptionalBoolean(linux, "x11"),
      wayland: readOptionalBoolean(structured, "wayland") ?? readOptionalBoolean(linux, "wayland"),
      atspi:
        readOptionalBoolean(structured, "atspi") ??
        readOptionalBoolean(structured, "at_spi") ??
        readOptionalBoolean(linux, "atspi"),
      rawText: result.text,
      ...(structured !== undefined ? { rawStructured: structured } : {}),
    };
  }

  async healthReport(signal?: AbortSignal): Promise<{
    readonly text: string;
    readonly structured?: Readonly<Record<string, unknown>> | undefined;
  }> {
    const result = await this.driver.callTool(
      "health_report",
      "{}",
      signal !== undefined ? { signal } : undefined,
    );
    const structured = parseJsonRecord(result.structuredJson);
    return {
      text: result.text,
      ...(structured !== undefined ? { structured } : {}),
    };
  }

  async listApps(signal?: AbortSignal): Promise<CuaActionOutcome<ReadonlyArray<CuaDriverAppInfo>>> {
    const gate = this.egressGate.assertEgressAllowed("observe");
    if (!gate.allowed) return gate.outcome;
    const output = await this.driver.listApps(
      this.session !== undefined ? { session: this.session } : {},
      signal !== undefined ? { signal } : undefined,
    );
    return deliveredOutcome({ data: output.apps, nativeStatus: "ok" });
  }

  async listWindows(options?: {
    readonly pid?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<CuaActionOutcome<ReadonlyArray<CuaDriverWindowInfo>>> {
    const gate = this.egressGate.assertEgressAllowed("observe");
    if (!gate.allowed) return gate.outcome;
    const output = await this.driver.listWindows(
      {
        ...(options?.pid !== undefined ? { pid: options.pid } : {}),
        ...(this.session !== undefined ? { session: this.session } : {}),
      },
      options?.signal !== undefined ? { signal: options.signal } : undefined,
    );
    return deliveredOutcome({ data: output.windows, nativeStatus: "ok" });
  }

  async observeDesktop(options?: {
    readonly maxImageDimension?: number | undefined;
    readonly captureFilter?: CuaDriverCaptureFilterInput | undefined;
    readonly signal?: AbortSignal | undefined;
  }): Promise<CuaActionOutcome<DesktopObservation>> {
    const observeGate = this.egressGate.assertEgressAllowed("observe");
    if (!observeGate.allowed) return observeGate.outcome;
    const screenshotGate = this.egressGate.assertEgressAllowed("screenshot");
    if (!screenshotGate.allowed) return screenshotGate.outcome;

    const desktopInput = {
      ...(this.session !== undefined ? { session: this.session } : {}),
      ...(options?.maxImageDimension !== undefined
        ? { maxImageDimension: options.maxImageDimension }
        : {}),
    };
    const effectiveFilter = mergeCaptureFilters(this.defaultCaptureFilter, options?.captureFilter);
    const asyncOpts = options?.signal !== undefined ? { signal: options.signal } : undefined;
    const raw =
      effectiveFilter !== undefined && typeof this.driver.getDesktopStateFiltered === "function"
        ? await this.driver.getDesktopStateFiltered(desktopInput, effectiveFilter, asyncOpts)
        : await this.driver.getDesktopState(desktopInput, asyncOpts);

    if (raw.isError === true) {
      return mapNativeEffectToOutcome({
        effect: "refused",
        errorCode: raw.errorCode,
        summary: raw.text,
      });
    }

    const structured = parseJsonRecord(raw.structuredJson);
    const firstImage = raw.images?.[0];
    const pixelWidth =
      readOptionalNumber(structured, "screenshot_width") ??
      readOptionalNumber(structured, "width") ??
      firstImage?.width ??
      0;
    const pixelHeight =
      readOptionalNumber(structured, "screenshot_height") ??
      readOptionalNumber(structured, "height") ??
      firstImage?.height ??
      0;
    const scale = readOptionalNumber(structured, "scale") ?? 1;
    const logicalWidth =
      readOptionalNumber(structured, "logical_width") ??
      (scale > 0 ? pixelWidth / scale : pixelWidth);
    const logicalHeight =
      readOptionalNumber(structured, "logical_height") ??
      (scale > 0 ? pixelHeight / scale : pixelHeight);

    this.observationRevision += 1;
    const revision = this.observationRevision;
    const imageId = `desktop-rev-${revision}`;
    const coordinateSpace: CuaCoordinateSpace = {
      imageId,
      pixelWidth,
      pixelHeight,
      logicalOriginX: readOptionalNumber(structured, "logical_origin_x") ?? 0,
      logicalOriginY: readOptionalNumber(structured, "logical_origin_y") ?? 0,
      logicalWidth,
      logicalHeight,
      scale,
      scrollX: 0,
      scrollY: 0,
      unit: "pixel",
    };
    this.desktopCoordinateSpace = coordinateSpace;

    const targetRef: CuaTargetRef = {
      surface: "desktop",
      hostId: this.hostId,
      targetId: "desktop",
      controlGeneration: this.controlGeneration,
      observationRevision: revision,
      rootId: imageId,
    };

    const imageBase64 = extractImageBase64(firstImage);

    return deliveredOutcome({
      data: {
        targetRef,
        coordinateSpace,
        evidence: {
          surface: "desktop",
          hostId: this.hostId,
          targetId: "desktop",
          controlGeneration: this.controlGeneration,
          observationRevision: revision,
          rootId: imageId,
          coordinateSpace,
          text: this.egressGate.redactText(raw.text),
          ...(imageBase64 !== undefined
            ? { imageBase64, imageMimeType: firstImage?.mimeType ?? "image/png" }
            : {}),
          raw,
        },
      },
      nativeStatus: "observed",
    });
  }

  async observeWindow(
    pid: number,
    windowId: bigint,
    options?: {
      readonly includeAccessibilityTree?: boolean | undefined;
      readonly includeScreenshot?: boolean | undefined;
      readonly captureFilter?: CuaDriverCaptureFilterInput | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<CuaActionOutcome<DesktopWindowObservation>> {
    const observeGate = this.egressGate.assertEgressAllowed("observe");
    if (!observeGate.allowed) return observeGate.outcome;
    const axGate = this.egressGate.assertEgressAllowed("ax");
    if (!axGate.allowed) return axGate.outcome;
    if (options?.includeScreenshot === true) {
      const screenshotGate = this.egressGate.assertEgressAllowed("screenshot");
      if (!screenshotGate.allowed) return screenshotGate.outcome;
    }

    const windowInput = {
      pid,
      windowId,
      ...(this.session !== undefined ? { session: this.session } : {}),
      includeAccessibilityTree: options?.includeAccessibilityTree ?? true,
      includeScreenshot: options?.includeScreenshot ?? false,
      treeFormat: "both",
    };
    const effectiveFilter =
      options?.includeScreenshot === true
        ? mergeCaptureFilters(this.defaultCaptureFilter, options?.captureFilter)
        : undefined;
    const asyncOpts = options?.signal !== undefined ? { signal: options.signal } : undefined;
    const appsPromise: Promise<CuaDriverListAppsOutput | undefined> =
      typeof this.driver.listApps === "function"
        ? this.driver
            .listApps(this.session !== undefined ? { session: this.session } : {}, asyncOpts)
            .catch(() => undefined)
        : Promise.resolve(undefined);
    let raw: CuaDriverWindowStateOutput;
    try {
      raw =
        effectiveFilter !== undefined && typeof this.driver.getWindowStateFiltered === "function"
          ? await this.driver.getWindowStateFiltered(windowInput, effectiveFilter, asyncOpts)
          : await this.driver.getWindowState(windowInput, asyncOpts);
    } catch (error) {
      const mapped = mapThrownDriverToolError<DesktopWindowObservation>(error);
      if (mapped !== undefined) return mapped;
      throw error;
    }
    const appsOutput = await appsPromise;
    const isFrontmost =
      appsOutput !== undefined && appsOutput.apps.some((app) => app.active === true)
        ? appsOutput.apps.some((app) => app.pid === pid && app.active === true)
        : undefined;

    const forbidden = checkForbiddenWindowTarget({
      appName: raw.appName,
      bundleId: raw.bundleId,
      title: raw.windowTitle,
      url: raw.url,
      elevated: raw.elevated,
    });
    if (forbidden !== undefined) {
      return forbidden;
    }

    this.observationRevision += 1;
    const revision = this.observationRevision;
    const targetId = windowTargetKey(pid, windowId);
    const rootId = raw.rootId ?? raw.snapshotId ?? `${targetId}:rev:${revision}`;

    const elements: DesktopObservedElement[] = [];
    const elementsByRef = new Map<string, DesktopObservedElement>();
    for (const el of raw.elements ?? []) {
      const opaqueRef = el.elementToken ?? `${rootId}#${el.elementIndex.toString()}`;
      const normalizedLabel = el.label !== undefined ? normalizeElementName(el.label) : undefined;
      const observed: DesktopObservedElement = {
        opaqueRef,
        elementIndex: el.elementIndex,
        rootId,
        fingerprint: {
          role: el.role,
          ...(normalizedLabel !== undefined ? { name: normalizedLabel } : {}),
          ...(el.enabled !== undefined ? { enabled: el.enabled } : {}),
          ...(el.automationId !== undefined ? { automationId: el.automationId } : {}),
        },
        isPassword: el.isPassword === true,
        ...(el.url !== undefined ? { url: el.url } : {}),
        ...(el.frame !== undefined
          ? { frame: { x: el.frame.x, y: el.frame.y, width: el.frame.w, height: el.frame.h } }
          : {}),
      };
      elements.push(observed);
      elementsByRef.set(opaqueRef, observed);
    }

    const bounds = raw.windowBounds;
    const pixelWidth = raw.screenshotWidth ?? bounds?.width ?? 0;
    const pixelHeight = raw.screenshotHeight ?? bounds?.height ?? 0;
    const scale = raw.screenshotScale ?? 1;
    const coordinateSpace: CuaCoordinateSpace | undefined =
      pixelWidth > 0 && pixelHeight > 0
        ? {
            imageId: raw.snapshotId ?? `${targetId}:img:${revision}`,
            pixelWidth,
            pixelHeight,
            logicalOriginX: bounds?.x ?? 0,
            logicalOriginY: bounds?.y ?? 0,
            logicalWidth: bounds?.width ?? (scale > 0 ? pixelWidth / scale : pixelWidth),
            logicalHeight: bounds?.height ?? (scale > 0 ? pixelHeight / scale : pixelHeight),
            scale,
            scrollX: 0,
            scrollY: 0,
            unit: "pixel",
          }
        : undefined;

    this.trackedWindows.set(targetId, {
      pid,
      windowId,
      targetId,
      observationRevision: revision,
      rootId,
      appName: raw.appName,
      bundleId: raw.bundleId,
      windowTitle: raw.windowTitle,
      url: raw.url,
      elevated: raw.elevated,
      coordinateSpace,
      elementsByRef,
    });

    const targetRef: CuaTargetRef = {
      surface: "desktop",
      hostId: this.hostId,
      targetId,
      controlGeneration: this.controlGeneration,
      observationRevision: revision,
      rootId,
    };

    const firstImage = raw.images?.[0];
    const imageBase64 =
      options?.includeScreenshot === true ? extractImageBase64(firstImage) : undefined;

    return deliveredOutcome({
      data: {
        targetRef,
        pid,
        windowId,
        rootId,
        appName: raw.appName,
        windowTitle: raw.windowTitle,
        ...(isFrontmost !== undefined ? { isFrontmost } : {}),
        elements,
        ...(coordinateSpace !== undefined ? { coordinateSpace } : {}),
        evidence: {
          surface: "desktop",
          hostId: this.hostId,
          targetId,
          controlGeneration: this.controlGeneration,
          observationRevision: revision,
          rootId,
          ...(coordinateSpace !== undefined ? { coordinateSpace } : {}),
          ...(raw.treeMarkdown !== undefined
            ? { text: this.egressGate.redactText(raw.treeMarkdown) }
            : {}),
          ...(imageBase64 !== undefined
            ? {
                imageBase64,
                imageMimeType: raw.screenshotMimeType ?? firstImage?.mimeType ?? "image/png",
              }
            : {}),
          raw,
        },
      },
      nativeStatus: "observed",
    });
  }

  /**
   * Clicks a semantic desktop element after verifying `controlGeneration`,
   * `observationRevision`, `rootId`, live semantic fingerprint (catching
   * Calculator View-menu `+1` shifts), and forbidden window/URL rules.
   */
  async clickElement(
    ref: CuaTargetRef,
    ctx: CuaDispatchContext,
    options?: {
      readonly deliveryMode?: "background" | "foreground" | undefined;
      readonly verifyLiveState?: boolean | undefined;
    },
  ): Promise<CuaActionOutcome<CuaDriverActionResult>> {
    if (ref.opaqueRef === undefined) {
      return refusedOutcome("invalid_argument", "clickElement requires targetRef.opaqueRef");
    }

    const tracked = this.trackedWindows.get(ref.targetId);
    if (tracked === undefined) {
      return refusedOutcome(
        "target_not_found",
        `Window target "${ref.targetId}" has not been observed yet`,
      );
    }

    const forbidden = checkForbiddenWindowTarget({
      appName: tracked.appName,
      bundleId: tracked.bundleId,
      title: tracked.windowTitle,
      url: tracked.url,
      elevated: tracked.elevated,
    });
    if (forbidden !== undefined) return forbidden;

    const currentEl = tracked.elementsByRef.get(ref.opaqueRef);
    if (currentEl?.url !== undefined && isBlockedApprovalUrl(currentEl.url)) {
      return refusedOutcome(
        "blocked_origin",
        `Refused clicking element pointing to blocked Stripe Link approval URL: ${currentEl.url}`,
      );
    }

    // Live refresh catches silent index shifts; because getWindowState rotates cua-driver's
    // snapshot id, dispatch the fresh live elementToken once the fingerprint matches.
    let liveRootId = currentEl?.rootId ?? tracked.rootId;
    let liveFingerprint = currentEl?.fingerprint;
    let dispatchElementToken = ref.opaqueRef;
    if (options?.verifyLiveState !== false) {
      let liveState: CuaDriverWindowStateOutput;
      try {
        liveState = await this.driver.getWindowState(
          {
            pid: tracked.pid,
            windowId: tracked.windowId,
            ...(this.session !== undefined ? { session: this.session } : {}),
            includeAccessibilityTree: true,
            includeScreenshot: false,
            treeFormat: "elements",
          },
          ctx.signal !== undefined ? { signal: ctx.signal } : undefined,
        );
      } catch (error) {
        const mapped = mapThrownDriverToolError<CuaDriverActionResult>(error);
        if (mapped !== undefined) return mapped;
        throw error;
      }

      const liveForbidden = checkForbiddenWindowTarget({
        appName: liveState.appName ?? tracked.appName,
        bundleId: liveState.bundleId ?? tracked.bundleId,
        title: liveState.windowTitle ?? tracked.windowTitle,
        url: liveState.url ?? tracked.url,
        elevated: liveState.elevated ?? tracked.elevated,
      });
      if (liveForbidden !== undefined) return liveForbidden;

      if (liveState.rootId !== undefined) {
        liveRootId = liveState.rootId;
      } else if (
        liveState.snapshotId !== undefined &&
        tracked.rootId.startsWith(liveState.snapshotId.split(":")[0] ?? "")
      ) {
        liveRootId = liveState.snapshotId;
      }

      const expectedFingerprint = ref.fingerprint ?? currentEl?.fingerprint;
      let matched = (liveState.elements ?? []).find(
        (el) =>
          el.elementToken === ref.opaqueRef ||
          `${liveRootId}#${el.elementIndex.toString()}` === ref.opaqueRef ||
          `${tracked.rootId}#${el.elementIndex.toString()}` === ref.opaqueRef ||
          (currentEl !== undefined && el.elementIndex === currentEl.elementIndex),
      );
      if (
        expectedFingerprint?.automationId !== undefined &&
        expectedFingerprint.automationId.length > 0 &&
        liveState.elements !== undefined
      ) {
        const matchesExpected = (el: CuaDriverWindowElement): boolean => {
          if (el.automationId !== expectedFingerprint.automationId) return false;
          if (normalizeElementRole(el.role) !== normalizeElementRole(expectedFingerprint.role)) {
            return false;
          }
          if (expectedFingerprint.name !== undefined) {
            const observedName = el.label !== undefined ? normalizeElementName(el.label) : "";
            if (observedName !== normalizeElementName(expectedFingerprint.name)) return false;
          }
          if (
            expectedFingerprint.enabled !== undefined &&
            el.enabled !== undefined &&
            el.enabled !== expectedFingerprint.enabled
          ) {
            return false;
          }
          return true;
        };
        if (matched === undefined || !matchesExpected(matched)) {
          const uniqueCandidates = liveState.elements.filter(matchesExpected);
          if (uniqueCandidates.length === 1) {
            matched = uniqueCandidates[0];
          }
        }
      }
      if (matched !== undefined) {
        const normalizedName =
          matched.label !== undefined ? normalizeElementName(matched.label) : undefined;
        liveFingerprint = {
          role: matched.role,
          ...(normalizedName !== undefined ? { name: normalizedName } : {}),
          ...(matched.enabled !== undefined ? { enabled: matched.enabled } : {}),
          ...(matched.automationId !== undefined ? { automationId: matched.automationId } : {}),
        };
        if (matched.elementToken !== undefined && matched.elementToken.length > 0) {
          dispatchElementToken = matched.elementToken;
        }
      } else if (liveState.elements !== undefined) {
        if (currentEl !== undefined) {
          return refusedOutcome(
            "stale_observation_revision",
            `Element ref "${ref.opaqueRef}" is no longer present in live window state; re-observe before clicking`,
            { nativeStatus: "stale_element_token" },
          );
        }
        liveFingerprint = undefined;
      }
    }

    const refForValidation: CuaTargetRef =
      ref.fingerprint !== undefined || currentEl === undefined
        ? ref
        : { ...ref, fingerprint: currentEl.fingerprint };

    const validation = validateTargetRef(refForValidation, {
      surface: "desktop",
      hostId: this.hostId,
      targetId: tracked.targetId,
      controlGeneration: this.controlGeneration,
      observationRevision: tracked.observationRevision,
      rootId: liveRootId,
      opaqueRef: ref.opaqueRef,
      ...(liveFingerprint !== undefined ? { fingerprint: liveFingerprint } : {}),
    });
    if (!validation.ok) {
      return validation.outcome;
    }

    return dispatchWithAbortGuard(
      ctx,
      () => ({
        controlGeneration: this.controlGeneration,
        observationRevision: tracked.observationRevision,
      }),
      async () => {
        try {
          const result = await this.driver.click(
            {
              target: this.buildWindowTarget(tracked.pid, tracked.windowId),
              position: this.buildElementPosition(dispatchElementToken),
              deliveryMode: options?.deliveryMode === "foreground" ? 1 : 0,
              ...(this.session !== undefined ? { session: this.session } : {}),
            },
            ctx.signal !== undefined ? { signal: ctx.signal } : undefined,
          );
          return mapNativeEffectToOutcome({
            effect: result.effect,
            errorCode: result.error?.code,
            summary: result.summary,
            hint: result.error?.hint ?? result.nextStep,
            data: result,
          });
        } catch (error) {
          const mapped = mapThrownDriverToolError<CuaDriverActionResult>(error);
          if (mapped !== undefined) return mapped;
          throw error;
        }
      },
    );
  }

  /**
   * Clicks explicit `(x, y)` coordinates ONLY after validating against the last
   * captured `CuaCoordinateSpace` (preventing out-of-bounds clicks like `(5000, 5000)`
   * on `1280x720` before touching `cua-driver`).
   */
  async clickCoordinates(
    ref: CuaTargetRef,
    point: CuaPoint,
    ctx: CuaDispatchContext,
    options?: {
      readonly unit?: CuaCoordinateUnit | undefined;
      readonly deliveryMode?: "background" | "foreground" | undefined;
    },
  ): Promise<CuaActionOutcome<CuaDriverActionResult>> {
    const isDesktop = ref.targetId === "desktop";
    const tracked = isDesktop ? undefined : this.trackedWindows.get(ref.targetId);

    if (!isDesktop && tracked === undefined) {
      return refusedOutcome(
        "target_not_found",
        `Window target "${ref.targetId}" has not been observed yet`,
      );
    }

    if (tracked !== undefined) {
      const forbidden = checkForbiddenWindowTarget({
        appName: tracked.appName,
        bundleId: tracked.bundleId,
        title: tracked.windowTitle,
        url: tracked.url,
        elevated: tracked.elevated,
      });
      if (forbidden !== undefined) return forbidden;
    }

    const coordinateSpace = isDesktop ? this.desktopCoordinateSpace : tracked?.coordinateSpace;
    if (coordinateSpace === undefined) {
      return refusedOutcome(
        "missing_coordinate_frame",
        `Coordinate click on "${ref.targetId}" requires capturing a frame first`,
      );
    }

    // The driver reads coordinates as pixels of the last screenshot.
    const pixel = transformCoordinatePoint(
      coordinateSpace,
      point,
      options?.unit ?? coordinateSpace.unit,
      "pixel",
    );
    if (!pixel.ok) {
      return pixel.outcome;
    }

    const validation = validateTargetRef(ref, {
      surface: "desktop",
      hostId: this.hostId,
      targetId: ref.targetId,
      controlGeneration: this.controlGeneration,
      observationRevision: isDesktop ? this.observationRevision : tracked!.observationRevision,
      rootId: isDesktop ? coordinateSpace.imageId : tracked!.rootId,
    });
    if (!validation.ok) {
      return validation.outcome;
    }

    return dispatchWithAbortGuard(
      ctx,
      () => ({
        controlGeneration: this.controlGeneration,
        observationRevision: isDesktop ? this.observationRevision : tracked!.observationRevision,
      }),
      async () => {
        try {
          const result = await this.driver.click(
            {
              target: isDesktop
                ? this.buildDesktopTarget()
                : this.buildWindowTarget(tracked!.pid, tracked!.windowId),
              position: this.buildCoordinatePosition(pixel.point),
              deliveryMode: options?.deliveryMode === "foreground" ? 1 : 0,
              ...(this.session !== undefined ? { session: this.session } : {}),
            },
            ctx.signal !== undefined ? { signal: ctx.signal } : undefined,
          );
          return mapNativeEffectToOutcome({
            effect: result.effect,
            errorCode: result.error?.code,
            summary: result.summary,
            hint: result.error?.hint ?? result.nextStep,
            data: result,
          });
        } catch (error) {
          const mapped = mapThrownDriverToolError<CuaDriverActionResult>(error);
          if (mapped !== undefined) return mapped;
          throw error;
        }
      },
    );
  }

  /** Checks a ref for keyboard input, including the element it names, if any. */
  private validateInputRef(
    ref: CuaTargetRef,
    tracked: TrackedWindowState,
  ): CuaRefusedOutcome | undefined {
    const element =
      ref.opaqueRef !== undefined ? tracked.elementsByRef.get(ref.opaqueRef) : undefined;
    const validation = validateTargetRef(ref, {
      surface: "desktop",
      hostId: this.hostId,
      targetId: tracked.targetId,
      controlGeneration: this.controlGeneration,
      observationRevision: tracked.observationRevision,
      rootId: tracked.rootId,
      ...(element !== undefined ? { fingerprint: element.fingerprint } : {}),
    });
    if (!validation.ok) return validation.outcome;
    if (ref.opaqueRef !== undefined && element === undefined) {
      return refusedOutcome(
        "stale_observation_revision",
        `Element ref "${ref.opaqueRef}" is not in the last observation; re-observe first`,
        { nativeStatus: "stale_element_token" },
      );
    }
    return undefined;
  }

  /** Only the driver's JSON tools can send keyboard input to one element instead of the focus. */
  private callInputTool(
    name: "click" | "type_text" | "press_key" | "scroll",
    tracked: TrackedWindowState,
    input: Readonly<Record<string, unknown>>,
    signal: AbortSignal | undefined,
  ): Promise<CuaDriverToolResult> {
    return this.driver.callTool(
      name,
      JSON.stringify({
        ...input,
        pid: tracked.pid,
        ...(this.session !== undefined ? { session: this.session } : {}),
      }),
      signal !== undefined ? { signal } : undefined,
    );
  }

  /**
   * The driver refuses to insert text straight into a field in some web pages, before typing
   * anything. Pressing the field and then typing into the window works there.
   */
  private async typeIntoElement(
    opaqueRef: string,
    tracked: TrackedWindowState,
    text: string,
    signal: AbortSignal | undefined,
  ): Promise<CuaActionOutcome<CuaDriverToolResult>> {
    const element = { element_token: opaqueRef };
    const direct = this.mapToolResult(
      await this.callInputTool("type_text", tracked, { text, ...element }, signal),
    );
    if (direct.status !== "refused" || direct.refusalCode !== "background_unavailable") {
      return direct;
    }
    const window = { window_id: Number(tracked.windowId) };
    const pressed = this.mapToolResult(
      await this.callInputTool("click", tracked, { ...window, ...element }, signal),
    );
    if (pressed.status === "refused") return pressed;
    return this.mapToolResult(
      await this.callInputTool("type_text", tracked, { text, ...window }, signal),
    );
  }

  async typeText(
    ref: CuaTargetRef,
    text: string,
    ctx: CuaDispatchContext,
    options?: { readonly isSecret?: boolean | undefined },
  ): Promise<CuaActionOutcome<CuaDriverToolResult>> {
    const tracked = this.trackedWindows.get(ref.targetId);
    if (tracked === undefined) {
      return refusedOutcome("target_not_found", `Window target "${ref.targetId}" not observed`);
    }

    const forbidden = checkForbiddenWindowTarget({
      appName: tracked.appName,
      bundleId: tracked.bundleId,
      title: tracked.windowTitle,
      url: tracked.url,
      elevated: tracked.elevated,
    });
    if (forbidden !== undefined) return forbidden;

    const invalid = this.validateInputRef(ref, tracked);
    if (invalid !== undefined) return invalid;

    if (options?.isSecret === true) {
      this.egressGate.markSecretTaint([text]);
    }

    return dispatchWithAbortGuard(
      ctx,
      () => ({
        controlGeneration: this.controlGeneration,
        observationRevision: tracked.observationRevision,
      }),
      async () => {
        try {
          if (ref.opaqueRef !== undefined) {
            return await this.typeIntoElement(ref.opaqueRef, tracked, text, ctx.signal);
          }
          const result = await this.driver.typeText(
            {
              text,
              target: this.buildWindowTarget(tracked.pid, tracked.windowId),
              ...(this.session !== undefined ? { session: this.session } : {}),
            },
            ctx.signal !== undefined ? { signal: ctx.signal } : undefined,
          );
          return this.mapToolResult(result);
        } catch (error) {
          const mapped = mapThrownDriverToolError<CuaDriverToolResult>(error);
          if (mapped !== undefined) return mapped;
          throw error;
        }
      },
    );
  }

  async pressKey(
    ref: CuaTargetRef,
    key: string,
    ctx: CuaDispatchContext,
    modifiers?: ReadonlyArray<string>,
  ): Promise<CuaActionOutcome<CuaDriverToolResult>> {
    const tracked = this.trackedWindows.get(ref.targetId);
    if (tracked === undefined) {
      return refusedOutcome("target_not_found", `Window target "${ref.targetId}" not observed`);
    }

    const forbidden = checkForbiddenWindowTarget({
      appName: tracked.appName,
      bundleId: tracked.bundleId,
      title: tracked.windowTitle,
      url: tracked.url,
      elevated: tracked.elevated,
    });
    if (forbidden !== undefined) return forbidden;

    const invalid = this.validateInputRef(ref, tracked);
    if (invalid !== undefined) return invalid;

    return dispatchWithAbortGuard(
      ctx,
      () => ({
        controlGeneration: this.controlGeneration,
        observationRevision: tracked.observationRevision,
      }),
      async () => {
        try {
          const input = { key, ...(modifiers !== undefined ? { modifiers: [...modifiers] } : {}) };
          const result =
            ref.opaqueRef !== undefined
              ? await this.callInputTool(
                  "press_key",
                  tracked,
                  { ...input, element_token: ref.opaqueRef },
                  ctx.signal,
                )
              : await this.driver.pressKey(
                  {
                    ...input,
                    target: this.buildWindowTarget(tracked.pid, tracked.windowId),
                    ...(this.session !== undefined ? { session: this.session } : {}),
                  },
                  ctx.signal !== undefined ? { signal: ctx.signal } : undefined,
                );
          return this.mapToolResult(result);
        } catch (error) {
          const mapped = mapThrownDriverToolError<CuaDriverToolResult>(error);
          if (mapped !== undefined) return mapped;
          throw error;
        }
      },
    );
  }

  async invokeMenu(
    ref: CuaTargetRef,
    path: ReadonlyArray<string>,
    ctx: CuaDispatchContext,
    options?: { readonly deliveryMode?: "background" | "foreground" | undefined },
  ): Promise<CuaActionOutcome<CuaDriverToolResult>> {
    const tracked = this.trackedWindows.get(ref.targetId);
    if (tracked === undefined) {
      return refusedOutcome("target_not_found", `Window target "${ref.targetId}" not observed`);
    }

    const forbidden = checkForbiddenWindowTarget({
      appName: tracked.appName,
      bundleId: tracked.bundleId,
      title: tracked.windowTitle,
      url: tracked.url,
      elevated: tracked.elevated,
    });
    if (forbidden !== undefined) return forbidden;

    const validation = validateTargetRef(ref, {
      surface: "desktop",
      hostId: this.hostId,
      targetId: tracked.targetId,
      controlGeneration: this.controlGeneration,
      observationRevision: tracked.observationRevision,
      rootId: tracked.rootId,
    });
    if (!validation.ok) return validation.outcome;

    return dispatchWithAbortGuard(
      ctx,
      () => ({
        controlGeneration: this.controlGeneration,
        observationRevision: tracked.observationRevision,
      }),
      async () => {
        try {
          const result = await this.driver.invokeMenu(
            {
              pid: tracked.pid,
              windowId: tracked.windowId,
              path: [...path],
              deliveryMode: options?.deliveryMode === "foreground" ? 1 : 0,
              ...(this.session !== undefined ? { session: this.session } : {}),
            },
            ctx.signal !== undefined ? { signal: ctx.signal } : undefined,
          );
          return this.mapToolResult(result);
        } catch (error) {
          const mapped = mapThrownDriverToolError<CuaDriverToolResult>(error);
          if (mapped !== undefined) return mapped;
          throw error;
        }
      },
    );
  }

  async scroll(
    ref: CuaTargetRef,
    scroll: DesktopScroll,
    ctx: CuaDispatchContext,
  ): Promise<CuaActionOutcome<CuaDriverToolResult>> {
    const tracked = this.trackedWindows.get(ref.targetId);
    if (tracked === undefined) {
      return refusedOutcome("target_not_found", `Window target "${ref.targetId}" not observed`);
    }

    const forbidden = checkForbiddenWindowTarget({
      appName: tracked.appName,
      bundleId: tracked.bundleId,
      title: tracked.windowTitle,
      url: tracked.url,
      elevated: tracked.elevated,
    });
    if (forbidden !== undefined) return forbidden;

    const invalid = this.validateInputRef(ref, tracked);
    if (invalid !== undefined) return invalid;

    const deltaX = Math.round(scroll.deltaX ?? 0);
    const deltaY = Math.round(scroll.deltaY ?? 0);
    if (
      (deltaX === 0 && deltaY === 0) ||
      !(Math.max(Math.abs(deltaX), Math.abs(deltaY)) <= MAX_SCROLL_DELTA)
    ) {
      return refusedOutcome(
        "invalid_argument",
        `Scroll requires deltaX or deltaY in pixels, up to ${MAX_SCROLL_DELTA}`,
      );
    }
    const space = tracked.coordinateSpace;
    if (space === undefined) {
      return refusedOutcome(
        "missing_coordinate_frame",
        `Scroll in "${ref.targetId}" requires observing the window first`,
      );
    }
    const toUnit = this.scrollWindow !== undefined ? "logical" : "pixel";
    const at = this.resolveScrollPoint(ref, scroll, tracked, space, toUnit);
    if (!at.ok) return at.outcome;

    return dispatchWithAbortGuard(
      ctx,
      () => ({
        controlGeneration: this.controlGeneration,
        observationRevision: tracked.observationRevision,
      }),
      async () => {
        if (this.scrollWindow !== undefined) {
          const sent = await this.scrollWindow({
            windowId: tracked.windowId,
            point: {
              x: at.point.x - space.logicalOriginX,
              y: at.point.y - space.logicalOriginY,
            },
            deltaX,
            deltaY,
          });
          return sent
            ? mapNativeEffectToOutcome({
                effect: "unverifiable",
                summary: "Scrolled. Observe the window to see what moved.",
              })
            : refusedOutcome("target_not_found", "The window is gone; list windows again");
        }
        try {
          let outcome: CuaActionOutcome<CuaDriverToolResult> | undefined;
          for (const [delta, forward, back] of [
            [deltaY, "down", "up"],
            [deltaX, "right", "left"],
          ] as const) {
            if (delta === 0) continue;
            outcome = this.mapToolResult(
              await this.callInputTool(
                "scroll",
                tracked,
                {
                  window_id: Number(tracked.windowId),
                  x: at.point.x,
                  y: at.point.y,
                  direction: delta > 0 ? forward : back,
                  amount: Math.min(
                    MAX_WHEEL_NOTCHES,
                    Math.max(1, Math.round(Math.abs(delta) / WHEEL_NOTCH_PIXELS)),
                  ),
                },
                ctx.signal,
              ),
            );
            if (outcome.status === "refused") return outcome;
          }
          return outcome!;
        } catch (error) {
          const mapped = mapThrownDriverToolError<CuaDriverToolResult>(error);
          if (mapped !== undefined) return mapped;
          throw error;
        }
      },
    );
  }

  /** The point to scroll at: the given one, the visible part of the element, or the middle. */
  private resolveScrollPoint(
    ref: CuaTargetRef,
    scroll: DesktopScroll,
    tracked: TrackedWindowState,
    space: CuaCoordinateSpace,
    toUnit: CuaCoordinateUnit,
  ): CoordinateTransformResult {
    if (scroll.point !== undefined) {
      return transformCoordinatePoint(space, scroll.point, scroll.unit ?? space.unit, toUnit);
    }
    const window: CuaDriverWindowBounds = {
      x: space.logicalOriginX,
      y: space.logicalOriginY,
      width: space.logicalWidth,
      height: space.logicalHeight,
    };
    const frame =
      ref.opaqueRef !== undefined ? tracked.elementsByRef.get(ref.opaqueRef)?.frame : window;
    const left = Math.max(window.x, frame?.x ?? Infinity);
    const top = Math.max(window.y, frame?.y ?? Infinity);
    const right = Math.min(window.x + window.width, frame ? frame.x + frame.width : 0);
    const bottom = Math.min(window.y + window.height, frame ? frame.y + frame.height : 0);
    if (left >= right || top >= bottom) {
      return {
        ok: false,
        outcome: refusedOutcome(
          "invalid_argument",
          `Element "${ref.opaqueRef}" is not in view, so it cannot be scrolled; scroll its parent or pass x and y`,
        ),
      };
    }
    const middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
    return transformCoordinatePoint(space, middle, "logical", toUnit);
  }

  /** Opens an app behind the user's windows, or in front of them with foreground delivery. */
  async launchApp(
    launch: DesktopLaunch,
    ctx: CuaDispatchContext,
    options?: { readonly deliveryMode?: "background" | "foreground" | undefined },
  ): Promise<CuaActionOutcome<DesktopLaunchedApp>> {
    for (const url of [undefined, ...(launch.urls ?? [])]) {
      const forbidden = checkForbiddenWindowTarget({
        appName: launch.name?.replace(/^.*\//u, "").replace(/\.app\/?$/iu, ""),
        bundleId: launch.bundleId,
        url,
      });
      if (forbidden !== undefined) return forbidden;
    }

    return dispatchWithAbortGuard(
      ctx,
      () => ({ controlGeneration: this.controlGeneration }),
      async () => {
        const callTool = (name: string, input: Readonly<Record<string, unknown>>) =>
          this.driver.callTool(
            name,
            JSON.stringify({
              ...input,
              ...(this.session !== undefined ? { session: this.session } : {}),
            }),
            ctx.signal !== undefined ? { signal: ctx.signal } : undefined,
          );
        try {
          const result = await callTool("launch_app", {
            ...(launch.name !== undefined ? { name: launch.name } : {}),
            ...(launch.bundleId !== undefined ? { bundle_id: launch.bundleId } : {}),
            ...(launch.urls !== undefined ? { urls: launch.urls } : {}),
            ...(launch.args !== undefined ? { additional_arguments: launch.args } : {}),
            ...(launch.newInstance === true ? { creates_new_application_instance: true } : {}),
          });
          const launched = parseLaunchedApp(result.structuredJson);
          if (launched === undefined) {
            const outcome = this.mapToolResult(result);
            return outcome.status === "refused"
              ? outcome
              : unknownOutcome("unverifiable", outcome.message ?? "The app did not report back");
          }
          if (options?.deliveryMode !== "foreground") {
            return deliveredOutcome({
              data: launched,
              message: launched.active
                ? `${launched.appName ?? "The app"} came to the front by itself`
                : undefined,
              nativeStatus: "launched",
            });
          }
          const fronted = this.mapToolResult(
            await callTool("bring_to_front", { pid: launched.pid }),
          );
          return deliveredOutcome({
            data: { ...launched, active: fronted.status === "delivered" },
            message: fronted.status === "delivered" ? undefined : fronted.message,
            nativeStatus: "launched",
          });
        } catch (error) {
          const mapped = mapThrownDriverToolError<DesktopLaunchedApp>(error);
          if (mapped !== undefined) return mapped;
          throw error;
        }
      },
    );
  }

  async shutdown(): Promise<void> {
    if (this.driver.shutdown !== undefined) {
      await this.driver.shutdown();
    }
    if (this.driver.uniffiDestroy !== undefined) {
      this.driver.uniffiDestroy();
    }
  }

  private mapToolResult(result: CuaDriverToolResult): CuaActionOutcome<CuaDriverToolResult> {
    if (result.action !== undefined) {
      return mapNativeEffectToOutcome({
        effect: result.action.effect,
        errorCode: result.action.error?.code ?? result.errorCode,
        summary: result.action.summary ?? this.egressGate.redactText(result.text),
        hint: result.action.error?.hint ?? result.action.nextStep,
        data: result,
      });
    }

    const structured = parseJsonRecord(result.structuredJson);
    const structuredEffect = readOptionalString(structured, "effect");
    if (structuredEffect !== undefined) {
      return mapNativeEffectToOutcome({
        effect: structuredEffect,
        errorCode: result.errorCode ?? readOptionalString(structured, "error_code"),
        summary: this.egressGate.redactText(result.text),
        data: result,
      });
    }

    if (result.isError === true) {
      return mapNativeEffectToOutcome({
        effect: "refused",
        errorCode: result.errorCode,
        summary: this.egressGate.redactText(result.text),
        data: result,
      });
    }

    return deliveredOutcome({
      data: result,
      message: this.egressGate.redactText(result.text),
      nativeStatus: "confirmed",
    });
  }

  private buildWindowTarget(pid: number, windowId: bigint): unknown {
    const WindowCtor = this.moduleFactories?.ActionTarget?.Window;
    if (WindowCtor !== undefined) {
      return new WindowCtor({ pid, windowId });
    }
    return { tag: "Window", inner: { pid, windowId } };
  }

  private buildDesktopTarget(): unknown {
    const DesktopCtor = this.moduleFactories?.ActionTarget?.Desktop;
    if (DesktopCtor !== undefined) {
      return new DesktopCtor({});
    }
    return { tag: "Desktop", inner: {} };
  }

  private buildElementPosition(elementToken: string): unknown {
    const ElementCtor = this.moduleFactories?.ClickPosition?.Element;
    if (ElementCtor !== undefined) {
      return new ElementCtor({ elementToken });
    }
    return { tag: "Element", inner: { elementToken } };
  }

  private buildCoordinatePosition(point: CuaPoint): unknown {
    const CoordCtor = this.moduleFactories?.ClickPosition?.Coordinates;
    if (CoordCtor !== undefined) {
      return new CoordCtor({ x: point.x, y: point.y });
    }
    return { tag: "Coordinates", inner: { x: point.x, y: point.y } };
  }
}
