// oxlint-disable effecttsgo/node-builtin-import -- FileSystem does not expose no-follow
// or non-blocking open flags, and the response must keep the validated descriptor.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as NodeStream from "@effect/platform-node/NodeStream";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { IMAGE_DIMENSIONS_HEADER_BYTES } from "@t3tools/shared/imageDimensions";
import { markdownDestinationHostPath } from "@t3tools/shared/markdownLinks";
import { viewedImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { isNetworkPath, isWindowsDrivePath } from "@t3tools/shared/path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

class MediaFileOpenError extends Schema.TaggedError<MediaFileOpenError>()("MediaFileOpenError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to open media file '${this.path}'.`;
  }
}

class MediaFileReadError extends Schema.TaggedError<MediaFileReadError>()("MediaFileReadError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to read media file '${this.path}'.`;
  }
}

class MediaFileStatError extends Schema.TaggedError<MediaFileStatError>()("MediaFileStatError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to read metadata for media file '${this.path}'.`;
  }
}

export interface OpenMediaFile {
  readonly handle: NodeFSP.FileHandle;
  readonly info: NodeFS.BigIntStats;
}

const realpathLikeFileSystem = (filePath: string) =>
  new Promise<string>((resolve, reject) => {
    NodeFS.realpath(filePath, (error, resolved) => (error ? reject(error) : resolve(resolved)));
  });

/** Null when the path cannot be resolved. */
const realPathWithoutNativeResolver = (filePath: string) =>
  Effect.promise(() => realpathLikeFileSystem(filePath).catch(() => null));

// Windows' native realpath returns ENOENT on drives without a mount-manager name
// (some USB and RAM-disk drivers), and UNKNOWN on some FUSE drives (rclone over
// WinFsp), although the file is readable.
export const canonicalPath = Effect.fn("AssetAccess.canonicalPath")(function* (filePath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.realPath(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound" || error.reason._tag === "Unknown",
      (error) =>
        realPathWithoutNativeResolver(filePath).pipe(
          Effect.filterOrFail(
            (resolved): resolved is string => resolved !== null,
            () => error,
          ),
        ),
    ),
  );
});

export const resolveCanonicalFile = Effect.fn("AssetAccess.resolveCanonicalFile")(function* (
  filePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const canonicalFile = Option.getOrNull(
    yield* ProjectFaviconResolver.optionOnNotFound(canonicalPath(filePath)),
  );
  if (canonicalFile === null) return null;

  const info = yield* ProjectFaviconResolver.optionOnNotFound(fileSystem.stat(canonicalFile));
  if (Option.isNone(info) || info.value.type !== "File") return null;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  return (yield* isServerInternalPath(canonicalFile)) ? null : canonicalFile;
});

export const resolveAbsoluteMediaFile = Effect.fn("AssetAccess.resolveAbsoluteMediaFile")(
  function* (filePath: string, workspaceRoot: string | undefined) {
    const path = yield* Path.Path;
    // Resolving a network path makes Windows sign in to its host with the
    // user's NTLM credentials, so only the thread's own project may be on a share.
    // Windows reads a `\\?\` path as written, `..` included, so the lookup gets
    // the resolved path this check approved.
    const requestedPath = path.resolve(filePath);
    if (
      isNetworkPath(filePath) &&
      (workspaceRoot === undefined ||
        !isWithinRoot(path, requestedPath, path.resolve(workspaceRoot)))
    ) {
      return null;
    }
    return yield* resolveCanonicalFile(requestedPath);
  },
);

export const openMediaFile = Effect.fn("openMediaFile")(function* (
  filePath: string,
  identity?: { readonly device: string; readonly inode: string },
) {
  return yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const before = await NodeFSP.lstat(filePath, { bigint: true });
        if (!before.isFile() || before.ino === 0n) return null;
        if (
          identity &&
          (before.dev.toString() !== identity.device || before.ino.toString() !== identity.inode)
        ) {
          return null;
        }

        // Windows lacks these flags; the descriptor/path identity checks still apply.
        const handle = await NodeFSP.open(
          filePath,
          NodeFS.constants.O_RDONLY |
            (NodeFS.constants.O_NOFOLLOW ?? 0) |
            (NodeFS.constants.O_NONBLOCK ?? 0),
        );
        let accepted = false;
        try {
          const info = await handle.stat({ bigint: true });
          if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino) return null;
          if (
            identity &&
            (info.dev.toString() !== identity.device || info.ino.toString() !== identity.inode)
          ) {
            return null;
          }
          // Match FileSystem.realPath's JS behavior; native realpath expands Windows 8.3 names too.
          if ((await realpathLikeFileSystem(filePath)) !== filePath) return null;
          const after = await NodeFSP.lstat(filePath, { bigint: true });
          if (!after.isFile() || info.dev !== after.dev || info.ino !== after.ino) return null;
          accepted = true;
          return { handle, info } satisfies OpenMediaFile;
        } finally {
          if (!accepted) await handle.close();
        }
      },
      catch: (cause) => new MediaFileOpenError({ path: filePath, cause }),
    }),
    (file) => (file ? Effect.promise(() => file.handle.close()) : Effect.void),
  );
});

/** Identity, size and nanosecond times, so it moves whenever the file is edited or replaced. */
export const mediaFileRevision = (info: NodeFS.BigIntStats) =>
  `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;

/** Follows links, as serving the path does. Null when nothing can be read there. */
export const readFileRevision = (filePath: string) =>
  Effect.promise(() =>
    NodeFSP.stat(filePath, { bigint: true }).then(mediaFileRevision, () => null),
  );

export const readMediaFileBytes = (filePath: string, file: OpenMediaFile, byteCount: number) =>
  Effect.tryPromise({
    try: async () => {
      const buffer = new Uint8Array(Math.min(byteCount, Number(file.info.size)));
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.handle.read(
          buffer,
          offset,
          buffer.length - offset,
          offset,
        );
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      return buffer.subarray(0, offset);
    },
    catch: (cause) => new MediaFileReadError({ path: filePath, cause }),
  });

export const statMediaFile = Effect.fn("statMediaFile")(function* (
  filePath: string,
  file: OpenMediaFile,
) {
  return yield* Effect.tryPromise({
    try: () => file.handle.stat({ bigint: true }),
    catch: (cause) => new MediaFileStatError({ path: filePath, cause }),
  });
});

export const streamMediaFile = (file: OpenMediaFile, offset: bigint, bytesToRead: bigint) => {
  const start = Number(offset);
  const end = Number(offset + bytesToRead - 1n);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    return null;
  }
  return NodeStream.fromReadable<Uint8Array>({
    evaluate: () =>
      file.handle.createReadStream({
        autoClose: false,
        start,
        end,
      }),
  });
};

const readViewedImage = Effect.fn("MediaFile.readViewedImage")(
  function* (source: string, cwd: string | null, ready: Deferred.Deferred<void>) {
    const path = yield* Path.Path;
    const preview = viewedImagePreviewPath(source);
    if (!preview) return;
    const filePath = /^file:/i.test(preview) ? markdownDestinationHostPath(preview) : preview;
    if (!filePath || filePath.includes("\0")) return;
    let requestedPath = filePath;
    if (!path.isAbsolute(filePath)) {
      if (!cwd || !path.isAbsolute(cwd) || isWindowsDrivePath(filePath) || isNetworkPath(filePath))
        return;
      requestedPath = path.resolve(cwd, filePath);
    }
    const canonical = yield* resolveAbsoluteMediaFile(requestedPath, cwd ?? undefined);
    if (!canonical || !viewedImagePreviewPath(canonical)) return;
    const file = yield* openMediaFile(canonical);
    if (
      !file ||
      file.info.size <= 0n ||
      file.info.size > BigInt(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
    )
      return;

    const size = Number(file.info.size);
    // Hold the notification reader for at most the usual image header. The open
    // descriptor pins larger files across unlink while the background read finishes.
    if (size > IMAGE_DIMENSIONS_HEADER_BYTES) yield* Deferred.succeed(ready, undefined);
    const bytes = yield* readMediaFileBytes(canonical, file, size);
    const mimeType = imageMimeTypeFromBytes(bytes);
    if (bytes.length !== size || mimeType === null) return;
    const after = yield* statMediaFile(canonical, file);
    if (after.size !== file.info.size || after.mtimeNs !== file.info.mtimeNs) return;
    return { bytes, mimeType };
  },
  Effect.scoped,
  Effect.timeout("1 second"),
  Effect.orElseSucceed(() => undefined),
);

export const startViewedImageRead = Effect.fn("MediaFile.startViewedImageRead")(function* (
  source: string,
  cwd: string | null,
) {
  const ready = yield* Deferred.make<void>();
  const read = yield* readViewedImage(source, cwd, ready).pipe(
    Effect.ensuring(Deferred.succeed(ready, undefined)),
    Effect.forkScoped({ startImmediately: true }),
  );
  yield* Deferred.await(ready);
  return read;
});
