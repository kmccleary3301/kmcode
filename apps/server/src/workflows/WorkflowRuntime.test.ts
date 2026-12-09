import { assert, describe, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { isDefinitionFileName, make, WorkflowDefinitions, gate } from "./WorkflowRuntime.ts";
import * as WorkflowStore from "./WorkflowStore.ts";
import * as Workflows from "./Workflows.ts";

it.effect("workflow services turn on and off with the engine scope", () =>
  Effect.gen(function* () {
    const starts = yield* Ref.make(0);
    const closedScopes = yield* Ref.make(0);
    const workflows = Workflows.Workflows.of({
      ...Workflows.off,
      start: () =>
        Ref.updateAndGet(starts, (count) => count + 1).pipe(
          Effect.map((count) => ({ runId: `run-${count}` })),
        ),
    });
    const definitions = WorkflowDefinitions.of({
      read: Effect.succeed({
        directory: "/tmp/workflows",
        single: false,
        files: [],
        problems: [],
        revision: 0,
        problem: null,
      }),
      save: () => Effect.succeed({ changed: true, problems: [] }),
      remove: () => Effect.succeed({ changed: true, problems: [] }),
      current: Effect.succeed([]),
      changes: Stream.empty,
    });
    const context = Context.make(Workflows.Workflows, workflows).pipe(
      Context.add(WorkflowDefinitions, definitions),
    );
    const runtime = Effect.gen(function* () {
      yield* Effect.addFinalizer(() => Ref.update(closedScopes, (count) => count + 1));
      return context;
    });

    const gated = yield* gate(runtime, "/tmp/workflows");
    const service = Context.get(gated.context, Workflows.Workflows);
    const initiallyOff = yield* service
      .start("test", {}, { idempotencyKey: "first" })
      .pipe(Effect.flip);
    assert.equal(initiallyOff.message, Workflows.OFF);

    yield* gated.turn(true);
    assert.deepStrictEqual(yield* service.start("test", {}, { idempotencyKey: "first" }), {
      runId: "run-1",
    });

    yield* gated.turn(false);
    const turnedOff = yield* service
      .start("test", {}, { idempotencyKey: "second" })
      .pipe(Effect.flip);
    assert.equal(turnedOff.message, Workflows.OFF);
    assert.equal(yield* Ref.get(starts), 1);
    assert.equal(yield* Ref.get(closedScopes), 1);
  }).pipe(Effect.provide(Path.layer)),
);

describe("workflow definition file names", () => {
  it("accepts only local JavaScript or TypeScript module names", () => {
    assert.equal(isDefinitionFileName("release.ts"), true);
    assert.equal(isDefinitionFileName("release.mjs"), true);
    assert.equal(isDefinitionFileName(".draft.ts"), false);
    assert.equal(isDefinitionFileName("../release.ts"), false);
    assert.equal(isDefinitionFileName("notes.md"), false);
  });
});

describe("workflow definition loading", () => {
  it.live("reloads imported local helpers on a new load sequence and tracks missing helpers", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const dir = yield* fs.makeTempDirectoryScoped();
      const entry = path.join(dir, "entry.ts");
      yield* fs.writeFileString(
        entry,
        `import { label } from "./helpers/label.ts";
T3.workflow(label, { version: 1, payload: Schema.Struct({}) }, () => Effect.void);
`,
      );
      const script = `
        import * as NodeFS from "node:fs";
        import * as NodePath from "node:path";
        import * as NodeServices from "@effect/platform-node/NodeServices";
        import * as Effect from "effect/Effect";
        import { loadDefinitions } from ${JSON.stringify(new URL("./WorkflowRuntime.ts", import.meta.url).href)};
        const file = process.argv.at(-1);
        const helpers = NodePath.join(NodePath.dirname(file), "helpers");
        const program = Effect.gen(function* () {
          const missing = new Set();
          const failed = yield* loadDefinitions(file, 1, missing).pipe(Effect.flip);
          NodeFS.mkdirSync(helpers, { recursive: true });
          NodeFS.writeFileSync(NodePath.join(helpers, "label.ts"), 'export const label = "first-version";\\n');
          const found1 = new Set();
          const loaded1 = yield* loadDefinitions(file, 2, found1);
          NodeFS.writeFileSync(NodePath.join(helpers, "label.ts"), 'export const label = "second-version";\\n');
          const loaded2 = yield* loadDefinitions(file, 3);
          const directory = NodeFS.realpathSync(NodePath.dirname(file));
          return [
            failed._tag,
            [...missing].map((item) => NodePath.relative(directory, NodeFS.realpathSync(item))),
            [...found1].map((item) => NodePath.relative(directory, NodeFS.realpathSync(item))),
            loaded1[0]?.name,
            loaded2[0]?.name,
          ];
        });
        console.log(JSON.stringify(await Effect.runPromise(Effect.provide(program, NodeServices.layer))));
      `;
      const child = yield* spawner.spawn(
        ChildProcess.make(process.execPath, ["--input-type=module", "--eval", script, entry], {
          cwd: import.meta.dirname,
        }),
      );
      const [stdout, stderr] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal(
        stdout.trim(),
        JSON.stringify([
          "WorkflowDefinitionsLoadError",
          ["helpers/label.ts"],
          ["helpers/label.ts"],
          "first-version",
          "second-version",
        ]),
        stderr,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects a file defining the same version twice and points load errors at the file line",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const dupFile = path.join(dir, "dup.ts");
        yield* fs.writeFileString(
          dupFile,
          `T3.workflow("same", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);
T3.workflow("same", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);
`,
        );
        const helperFile = path.join(dir, "my-crash.ts");
        yield* fs.writeFileString(
          helperFile,
          `export function boom() {



  throw new Error("boom");
}
`,
        );
        const crashFile = path.join(dir, "crash.ts");
        yield* fs.writeFileString(
          crashFile,
          `import { boom } from "./my-crash.ts";
boom();
`,
        );
        const changes = yield* PubSub.unbounded<string>();
        const defs = yield* make(dir).pipe(
          Effect.provide(
            Layer.mock(WorkflowStore.WorkflowStore)({
              changes,
              unfinished: Effect.succeed([]),
            }),
          ),
        );
        const snapshot = yield* defs.read;
        const dupEntry = snapshot.files.find((f) => f.name === "dup.ts");
        assert.equal(dupEntry?.workflows.length, 0);
        assert.equal(dupEntry?.problems[0]?.message, "same@1 is defined more than once.");
        const crashEntry = snapshot.files.find((f) => f.name === "crash.ts");
        assert.equal(crashEntry?.problems[0]?.line, 2);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
