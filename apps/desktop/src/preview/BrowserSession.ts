import type { Session } from "electron";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import { session } from "electron";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";

const PREVIEW_PARTITION_PREFIX = "persist:t3code-preview-";
/**
 * Incognito partitions deliberately omit the `persist:` prefix, which is what
 * makes Chromium keep them in memory and discard them with the process. They
 * still carry the product prefix so `isPartition` can admit them — the
 * `will-attach-webview` gate rejects anything it does not recognise.
 */
const PREVIEW_EPHEMERAL_PARTITION_PREFIX = "t3code-preview-ephemeral-";
const PROFILE_PARTITION_MARKER = "profile-";

export type BrowserSessionPartitionNamespace = "profile";

// Permissions granted to preview web content. `clipboard-sanitized-write` is the
// Electron permission behind `navigator.clipboard.writeText()` — note it is NOT
// `clipboard-write`, which is not a valid Electron permission name. Async
// clipboard writes are gated by the permission *check* handler (not only the
// request handler), so both handlers must allow it.
const ALLOWED_PREVIEW_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-sanitized-write",
  "geolocation",
  // Permission-aware sign-in widgets query this before using loopback redirects.
  "loopback-network",
  // Notifications stay ungranted: untrusted pages must not post OS notifications as KM Code.
  // Deliberately NOT local-fonts: preview sessions run untrusted web content,
  // and silently granting it would hand every page the user's installed-font
  // fingerprint (and font file bytes via FontData.blob()). The app's own font
  // picker runs in the main window session, which is unaffected by this list.
]);
const MAX_PROMPT_URL_LENGTH = 300;

export class BrowserSessionPartitionDerivationError extends Schema.TaggedError<BrowserSessionPartitionDerivationError>()(
  "BrowserSessionPartitionDerivationError",
  {
    scope: Schema.String,
    cause: Schema.instanceOf(PlatformError.PlatformError),
  },
) {
  override get message(): string {
    return `Failed to derive a desktop preview browser partition for scope ${this.scope}.`;
  }
}

export class BrowserSessionCreationError extends Schema.TaggedError<BrowserSessionCreationError>()(
  "BrowserSessionCreationError",
  {
    scope: Schema.String,
    partition: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to create a desktop preview browser session for scope ${this.scope} (partition ${this.partition}).`;
  }
}

export class BrowserSessionStorageClearError extends Schema.TaggedError<BrowserSessionStorageClearError>()(
  "BrowserSessionStorageClearError",
  {
    partition: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to clear desktop preview browser storage for partition ${this.partition}.`;
  }
}

export class BrowserSessionCacheClearError extends Schema.TaggedError<BrowserSessionCacheClearError>()(
  "BrowserSessionCacheClearError",
  {
    partition: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to clear the desktop preview browser cache for partition ${this.partition}.`;
  }
}

export const BrowserSessionGetSessionError = Schema.Union([
  BrowserSessionPartitionDerivationError,
  BrowserSessionCreationError,
]);
export type BrowserSessionGetSessionError = typeof BrowserSessionGetSessionError.Type;

export const BrowserSessionError = Schema.Union([
  BrowserSessionPartitionDerivationError,
  BrowserSessionCreationError,
  BrowserSessionStorageClearError,
  BrowserSessionCacheClearError,
]);
export type BrowserSessionError = typeof BrowserSessionError.Type;

export class BrowserSession extends Context.Service<
  BrowserSession,
  {
    readonly getPartition: (
      scope?: string,
      persistent?: boolean,
      namespace?: BrowserSessionPartitionNamespace,
    ) => Effect.Effect<string, BrowserSessionPartitionDerivationError>;
    readonly isPartition: (partition: string) => boolean;
    readonly getSession: (
      scope?: string,
      persistent?: boolean,
      namespace?: BrowserSessionPartitionNamespace,
    ) => Effect.Effect<Session, BrowserSessionGetSessionError>;
    /** Omit `partitions` to clear every known partition. */
    readonly clearCookies: (
      partitions?: ReadonlyArray<string>,
    ) => Effect.Effect<void, BrowserSessionStorageClearError>;
    readonly clearCache: (
      partitions?: ReadonlyArray<string>,
    ) => Effect.Effect<void, BrowserSessionCacheClearError>;
    readonly getMainFrameContentType?: (webContentsId: number) => string | null;
    readonly clearMainFrameContentType?: (webContentsId: number) => void;
  }
>()("@t3tools/desktop/preview/BrowserSession") {}

/**
 * Restricts a clear to the given partitions. Omitting them keeps the historical
 * "every partition" behaviour, which callers now only use for an explicit
 * "all profiles" action — a per-profile clear must never reach across profiles.
 */
const selectSessions = (
  sessions: ReadonlyMap<string, Session>,
  partitions: ReadonlyArray<string> | undefined,
): ReadonlyArray<readonly [string, Session]> =>
  [...sessions.entries()].filter(
    ([partition]) => partitions === undefined || partitions.includes(partition),
  );

/**
 * Scope bytes for the partition digest.
 *
 * `TextEncoder` replaces a lone UTF-16 surrogate with U+FFFD, so `"p\ud800"`
 * and `"p\ufffd"` would hash to the same partition and share cookies. Those
 * are distinct, supported ids, so lone surrogates are escaped to `\uXXXX`
 * first — and a literal backslash is doubled so the escape cannot be forged.
 * Every well-formed scope passes through byte-for-byte unchanged, which keeps
 * existing partitions (and the logins in them) where they are.
 */
const encodeScopeForDigest = (scope: string): Uint8Array =>
  new TextEncoder().encode(
    scope
      .replace(/\\/g, "\\\\")
      .replace(
        /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
        (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
      ),
  );

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* BrowserSessionMake() {
  const crypto = yield* Crypto.Crypto;
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  let permissionPromptOpen = false;
  const sessionsRef = yield* SynchronizedRef.make<ReadonlyMap<string, Session>>(new Map());
  const mainFrameContentTypes = new Map<number, string | null>();

  const getPartition = Effect.fn("BrowserSession.getPartition")(function* (
    scope = "shared",
    persistent = true,
    namespace?: BrowserSessionPartitionNamespace,
  ) {
    const digest = yield* crypto.digest("SHA-256", encodeScopeForDigest(scope)).pipe(
      Effect.mapError(
        (cause) =>
          new BrowserSessionPartitionDerivationError({
            scope,
            cause,
          }),
      ),
    );
    const prefix = persistent ? PREVIEW_PARTITION_PREFIX : PREVIEW_EPHEMERAL_PARTITION_PREFIX;
    // Legacy/default partitions are prefix + hex digest. The non-hex profile
    // marker creates a disjoint namespace while leaving every legacy default
    // partition byte-for-byte unchanged.
    return `${prefix}${namespace === "profile" ? PROFILE_PARTITION_MARKER : ""}${Hex.encode(digest).slice(0, 20)}`;
  });

  const getSession = Effect.fn("BrowserSession.getSession")(function* (
    scope = "shared",
    persistent = true,
    namespace?: BrowserSessionPartitionNamespace,
  ) {
    const partition = yield* getPartition(scope, persistent, namespace);
    return yield* SynchronizedRef.modifyEffect(sessionsRef, (sessions) => {
      const existing = sessions.get(partition);
      if (existing) return Effect.succeed([existing, sessions] as const);
      return Effect.try({
        try: () => {
          const browserSession = session.fromPartition(partition);
          // The guest keeps Electron's native User-Agent. Rewriting it in any
          // form — even variants that keep the Electron token — makes Cloudflare
          // Turnstile fail its integrity check with error 600010 and recreate
          // the challenge every few seconds, so logins behind it never complete
          // (#5002). Re-setting the unchanged native string is harmless, so it
          // is the rewritten string itself that trips the check.
          const clipboardReadDecisions = new Map<string, boolean>();
          const confirmClipboardRead = (
            rawUrl: string | undefined,
            callback: (granted: boolean) => void,
          ): void => {
            if (!rawUrl || permissionPromptOpen) {
              callback(false);
              return;
            }
            let origin: string;
            try {
              origin = new URL(rawUrl).origin;
            } catch {
              callback(false);
              return;
            }
            if (origin === "null") {
              callback(false);
              return;
            }
            const remembered = clipboardReadDecisions.get(origin);
            if (remembered !== undefined) {
              callback(remembered);
              return;
            }
            permissionPromptOpen = true;
            const promptOrigin =
              origin.length > MAX_PROMPT_URL_LENGTH
                ? `${origin.slice(0, MAX_PROMPT_URL_LENGTH)}…`
                : origin;
            runFork(
              electronDialog
                .showMessageBox({
                  type: "question",
                  buttons: ["Allow", "Block"],
                  message: `${promptOrigin} wants to see text and images copied to the clipboard`,
                  defaultId: 1,
                  cancelId: 1,
                })
                .pipe(
                  Effect.match({
                    onFailure: () => ({ granted: false, remember: false }),
                    onSuccess: ({ response }) => ({
                      granted: response === 0,
                      remember: true,
                    }),
                  }),
                  Effect.tap(({ granted, remember }) =>
                    Effect.sync(() => {
                      permissionPromptOpen = false;
                      if (remember) clipboardReadDecisions.set(origin, granted);
                      callback(granted);
                    }),
                  ),
                ),
            );
          };
          browserSession.setPermissionRequestHandler(
            (_webContents, permission, callback, details) => {
              if (permission === "clipboard-read") {
                confirmClipboardRead(
                  "requestingUrl" in details ? details.requestingUrl : undefined,
                  callback,
                );
                return;
              }
              callback(ALLOWED_PREVIEW_PERMISSIONS.has(permission));
            },
          );
          browserSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
            if (permission !== "clipboard-read") {
              return ALLOWED_PREVIEW_PERMISSIONS.has(permission);
            }
            if (!requestingOrigin) return false;
            try {
              const origin = new URL(requestingOrigin).origin;
              return origin !== "null" && clipboardReadDecisions.get(origin) === true;
            } catch {
              return false;
            }
          });
          browserSession.webRequest?.onHeadersReceived(
            { urls: ["http://*/*", "https://*/*"], types: ["mainFrame"] },
            (details, callback) => {
              if (typeof details.webContentsId === "number") {
                let contentType: string | null = null;
                if (details.responseHeaders) {
                  for (const [headerName, headerValues] of Object.entries(
                    details.responseHeaders,
                  )) {
                    if (headerName.toLowerCase() === "content-type" && headerValues.length > 0) {
                      contentType = headerValues[0] ?? null;
                      break;
                    }
                  }
                }
                mainFrameContentTypes.set(details.webContentsId, contentType);
              }
              callback({});
            },
          );
          const next = new Map(sessions);
          next.set(partition, browserSession);
          return [browserSession, next] as const;
        },
        catch: (cause) =>
          new BrowserSessionCreationError({
            scope,
            partition,
            cause,
          }),
      });
    });
  });

  return BrowserSession.of({
    getMainFrameContentType: (webContentsId) => mainFrameContentTypes.get(webContentsId) ?? null,
    clearMainFrameContentType: (webContentsId) => {
      mainFrameContentTypes.delete(webContentsId);
    },
    getPartition,
    isPartition: (partition) =>
      partition.startsWith(PREVIEW_PARTITION_PREFIX) ||
      partition.startsWith(PREVIEW_EPHEMERAL_PARTITION_PREFIX),
    getSession,
    clearCookies: Effect.fn("BrowserSession.clearCookies")(function* (partitions?) {
      const sessions = yield* SynchronizedRef.get(sessionsRef);
      yield* Effect.forEach(
        selectSessions(sessions, partitions),
        ([partition, browserSession]) =>
          Effect.tryPromise({
            try: () =>
              browserSession.clearStorageData({
                storages: ["cookies", "localstorage", "indexdb", "serviceworkers", "cachestorage"],
              }),
            catch: (cause) =>
              new BrowserSessionStorageClearError({
                partition,
                cause,
              }),
          }),
        { concurrency: "unbounded", discard: true },
      );
    }),
    clearCache: Effect.fn("BrowserSession.clearCache")(function* (partitions?) {
      const sessions = yield* SynchronizedRef.get(sessionsRef);
      yield* Effect.forEach(
        selectSessions(sessions, partitions),
        ([partition, browserSession]) =>
          Effect.tryPromise({
            try: () => browserSession.clearCache(),
            catch: (cause) =>
              new BrowserSessionCacheClearError({
                partition,
                cause,
              }),
          }),
        { concurrency: "unbounded", discard: true },
      );
    }),
  });
}).pipe(Effect.withSpan("BrowserSession.make"));

export const layer = Layer.effect(BrowserSession, make);
