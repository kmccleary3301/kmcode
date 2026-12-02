import { assert, describe, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { isDefinitionFileName, WorkflowDefinitions, gate } from "./WorkflowRuntime.ts";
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
