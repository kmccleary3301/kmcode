import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { discoverFolders, mergeProjectFolders } from "./WorkspaceFolders.ts";

it.effect("discovers nested repositories and keeps added folders distinct", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "workspace-folders-" }),
    );
    yield* fileSystem.makeDirectory(path.join(root, "api", ".git"), { recursive: true });
    yield* fileSystem.makeDirectory(path.join(root, "apps", "web", ".git"), {
      recursive: true,
    });
    yield* fileSystem.makeDirectory(path.join(root, "node_modules", "vendor", ".git"), {
      recursive: true,
    });

    const discovered = yield* discoverFolders(root);
    assert.deepEqual(discovered, [
      { path: path.join(root, "api"), name: "api", discovered: true },
      { path: path.join(root, "apps", "web"), name: "web", discovered: true },
    ]);
    assert.deepEqual(
      mergeProjectFolders(discovered, [
        { path: path.join(root, "api"), name: "renamed" },
        { path: "/outside/repository", name: "outside" },
      ]),
      [...discovered, { path: "/outside/repository", name: "outside" }],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
it.effect("honors t3.json repository ignores and discovers submodules, not linked worktrees", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "workspace-folders-" }),
    );
    yield* fileSystem.makeDirectory(path.join(root, ".git"), { recursive: true });
    yield* fileSystem.makeDirectory(path.join(root, "api", ".git"), { recursive: true });
    yield* fileSystem.makeDirectory(path.join(root, "vendor", "submodule"), { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(root, "vendor", "submodule", ".git"),
      "gitdir: ../../.git/modules/submodule",
    );
    yield* fileSystem.makeDirectory(path.join(root, "linked"), { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(root, "linked", ".git"),
      "gitdir: ../.git/worktrees/linked",
    );
    yield* fileSystem.writeFileString(
      path.join(root, "t3.json"),
      JSON.stringify({ ignoreRepositories: ["api"] }),
    );

    assert.deepEqual(yield* discoverFolders(root), [
      { path: root, name: path.basename(root), discovered: true },
      {
        path: path.join(root, "vendor", "submodule"),
        name: "submodule",
        discovered: true,
      },
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
it.effect("recognizes a worktree .git pointer and rejects an invalid .git file", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "workspace-folders-" }),
    );
    const gitMetadata = path.join(root, ".git");
    yield* fileSystem.writeFileString(gitMetadata, "not git metadata");
    assert.deepEqual(yield* discoverFolders(root), []);

    yield* fileSystem.writeFileString(gitMetadata, "gitdir: ../.git/worktrees/project");
    assert.deepEqual(yield* discoverFolders(root), [
      { path: root, name: path.basename(root), discovered: true },
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
it.effect("bounds long discovered folder names at grapheme boundaries", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "workspace-folders-" }),
    );
    // Labels are cut at 128 UTF-16 units; an emoji or flag across the cut is left out whole.
    const cut = `${"a".repeat(127)}🚀`;
    const fits = `${"b".repeat(126)}🚀`;
    const flag = `${"c".repeat(126)}🇩🇪`;
    const joined = `${"d".repeat(126)}👩‍💻`;
    for (const folder of [cut, fits, flag, joined]) {
      yield* fileSystem.makeDirectory(path.join(root, folder, ".git"), { recursive: true });
    }

    assert.deepEqual(yield* discoverFolders(root), [
      { path: path.join(root, cut), name: "a".repeat(127), discovered: true },
      { path: path.join(root, fits), name: fits, discovered: true },
      { path: path.join(root, flag), name: "c".repeat(126), discovered: true },
      { path: path.join(root, joined), name: "d".repeat(126), discovered: true },
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
