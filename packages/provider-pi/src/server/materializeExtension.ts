import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

export const materializeExtension = Effect.fn("materializeExtension")(function* (
  cacheDir: string,
  file: string,
  source: string,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(cacheDir, { recursive: true });
  const cachePath = cacheDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const dest = `${cachePath}/${file}`;
  const existing = yield* fs.readFileString(dest).pipe(Effect.orElseSucceed(() => ""));
  if (existing !== source) {
    // Concurrent launches read this file; stage it and rename so no reader sees partial content.
    yield* Effect.scoped(
      Effect.gen(function* () {
        const stagingDir = yield* fs.makeTempDirectoryScoped({ directory: cacheDir });
        const stagingPath = stagingDir.replace(/\\/g, "/").replace(/\/+$/, "");
        const staging = `${stagingPath}/${file}`;
        yield* fs.writeFileString(staging, source);
        yield* fs.rename(staging, dest).pipe(Effect.retry({ times: 3 }));
      }),
    );
  }
  return dest;
});
