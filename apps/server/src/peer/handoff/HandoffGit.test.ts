import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as HandoffGit from "./HandoffGit.ts";

const layer = HandoffGit.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const gitOutput = (cwd: string, args: ReadonlyArray<string>) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((processes) =>
      processes.run({
        operation: "HandoffGit.test",
        command: "git",
        cwd,
        args,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      }),
    ),
    Effect.map((result) => result.stdout),
    Effect.orDie,
  );

const git = (cwd: string, args: ReadonlyArray<string>) =>
  gitOutput(cwd, args).pipe(Effect.map((stdout) => stdout.trim()));

it.layer(layer)("handing a thread's git work to another checkout", (test) => {
  test.effect("moves its branch and exact working tree without changing the source index", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const handoff = yield* HandoffGit.HandoffGit;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-handoff-git-" });
        const origin = path.join(root, "origin.git");
        const seed = path.join(root, "seed");
        yield* fileSystem.makeDirectory(seed);
        yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
        yield* git(seed, ["init", "--quiet", "--initial-branch=main"]);
        yield* fileSystem.writeFileString(path.join(seed, "app.ts"), "export const version = 1;\n");
        yield* fileSystem.writeFileString(path.join(seed, "old.ts"), "export const gone = true;\n");
        yield* git(seed, ["add", "."]);
        yield* git(seed, ["commit", "--quiet", "-m", "start"]);
        yield* git(seed, ["remote", "add", "origin", origin]);
        yield* git(seed, ["push", "--quiet", "origin", "main"]);

        const laptop = path.join(root, "laptop");
        const receiver = path.join(root, "receiver");
        yield* git(root, ["clone", "--quiet", origin, laptop]);
        yield* git(root, ["clone", "--quiet", origin, receiver]);
        yield* git(laptop, ["checkout", "--quiet", "-b", "fix/login"]);
        yield* fileSystem.writeFileString(
          path.join(laptop, "app.ts"),
          "export const version = 2;\n",
        );
        yield* git(laptop, ["commit", "--quiet", "-am", "unpushed fix"]);
        yield* fileSystem.writeFileString(
          path.join(laptop, "app.ts"),
          "export const version = 3;\n",
        );
        yield* fileSystem.remove(path.join(laptop, "old.ts"));
        yield* fileSystem.writeFileString(path.join(laptop, ".gitignore"), ".env\n");
        yield* fileSystem.writeFileString(path.join(laptop, ".env"), "SECRET=1\n");
        yield* fileSystem.writeFileString(
          path.join(laptop, "new.ts"),
          "export const fresh = true;\n",
        );
        yield* git(laptop, ["add", "new.ts"]);
        const sourceStatus = yield* gitOutput(laptop, ["status", "--porcelain"]);
        const stagedBefore = yield* git(laptop, ["diff", "--cached", "--name-status"]);

        const outDir = path.join(root, "out");
        yield* fileSystem.makeDirectory(outDir);
        const packed = yield* handoff.pack({ cwd: laptop, handoffId: "move-1", outDir });
        assert.equal(packed.branch, "fix/login");
        assert.equal(yield* git(laptop, ["diff", "--cached", "--name-status"]), stagedBefore);
        assert.equal(yield* gitOutput(laptop, ["status", "--porcelain"]), sourceStatus);

        const worktreePath = path.join(root, "worktree");
        const applied = yield* handoff.apply({
          repoRoot: receiver,
          worktreePath,
          handoffId: "move-1",
          bundlePath: packed.bundlePath,
          branch: packed.branch,
          tip: packed.tip,
          snapshot: packed.snapshot,
        });
        assert.equal(applied.branch, "fix/login");
        assert.equal(yield* git(worktreePath, ["symbolic-ref", "--short", "HEAD"]), "fix/login");
        assert.equal(yield* git(worktreePath, ["rev-parse", "HEAD"]), packed.tip);
        assert.equal(
          yield* fileSystem.readFileString(path.join(worktreePath, "app.ts")),
          "export const version = 3;\n",
        );
        assert.equal(
          yield* git(worktreePath, ["show", "HEAD:app.ts"]),
          "export const version = 2;",
        );
        assert.equal(
          yield* fileSystem.readFileString(path.join(worktreePath, "new.ts")),
          "export const fresh = true;\n",
        );
        assert.isFalse(yield* fileSystem.exists(path.join(worktreePath, ".env")));
        const receiverStatus = (yield* gitOutput(worktreePath, ["status", "--porcelain"]))
          .split("\n")
          .filter((line) => line !== "")
          .sort();
        assert.deepEqual(receiverStatus, [" D old.ts", " M app.ts", "?? .gitignore", "?? new.ts"]);

        yield* applied.undo;
        assert.isFalse(yield* fileSystem.exists(worktreePath));
      }),
    ),
  );
});
