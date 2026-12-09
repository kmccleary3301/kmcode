import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { SourceControlProviderKind } from "@t3tools/contracts";

import type { PullRequestProviderApi } from "./PullRequestProvider.ts";
import * as PullRequestProviderRegistry from "./PullRequestProviderRegistry.ts";

function fakeProvider(kind: SourceControlProviderKind): PullRequestProviderApi {
  return {
    kind,
  } as unknown as PullRequestProviderApi;
}

it.effect("loads each pull request provider on first use and caches successes", () =>
  Effect.gen(function* () {
    const loads: Array<SourceControlProviderKind> = [];
    const github = fakeProvider("github");
    const gitlab = fakeProvider("gitlab");

    const registry = yield* PullRequestProviderRegistry.makeWithLoaders([
      {
        kind: "github",
        load: Effect.sync(() => {
          loads.push("github");
          return github;
        }),
      },
      {
        kind: "gitlab",
        load: Effect.sync(() => {
          loads.push("gitlab");
          return gitlab;
        }),
      },
    ]);

    assert.deepStrictEqual(loads, []);
    assert.deepStrictEqual(registry.loaded(), []);

    assert.strictEqual(yield* registry.get("github"), github);
    assert.strictEqual(yield* registry.get("github"), github);
    assert.deepStrictEqual(loads, ["github"]);
    assert.deepStrictEqual(registry.loaded(), [github]);

    assert.strictEqual(yield* registry.get("unknown"), null);
    assert.deepStrictEqual(loads, ["github"]);
  }),
);

it.effect("retries a pull request provider loader after a failed load", () =>
  Effect.gen(function* () {
    let attempts = 0;
    const github = fakeProvider("github");

    const registry = yield* PullRequestProviderRegistry.makeWithLoaders([
      {
        kind: "github",
        load: Effect.suspend(() => {
          attempts += 1;
          return attempts === 1
            ? Effect.die(new Error("transient import failure"))
            : Effect.succeed(github);
        }),
      },
    ]);

    const first = yield* Effect.exit(registry.get("github"));
    assert.isTrue(Exit.isFailure(first));
    assert.deepStrictEqual(registry.loaded(), []);

    assert.strictEqual(yield* registry.get("github"), github);
    assert.strictEqual(attempts, 2);
    assert.deepStrictEqual(registry.loaded(), [github]);
  }),
);
