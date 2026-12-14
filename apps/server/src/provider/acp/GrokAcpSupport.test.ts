import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  applyGrokAcpModelSelection,
  buildGrokAcpSpawnInput,
  grokAcpRuntimeProcessOwnership,
  grokAcpSpawnArgs,
  isValidGrokReasoningEffortToken,
  resolveGrokAcpBaseModelId,
} from "./GrokAcpSupport.ts";

describe("Grok ACP support", () => {
  it("selects launch arguments for each Grok runtime mode", () => {
    assert.deepEqual(grokAcpSpawnArgs(), ["agent", "stdio"]);
    assert.deepEqual(grokAcpSpawnArgs("auto"), ["--permission-mode", "auto", "agent", "stdio"]);
    assert.deepEqual(grokAcpSpawnArgs("full-access"), ["agent", "--always-approve", "stdio"]);
    assert.deepEqual(grokAcpSpawnArgs("approval-required"), [
      "--permission-mode",
      "default",
      "agent",
      "stdio",
    ]);
  });

  it("sets the xAI OAuth referrer and owns process groups according to the host", () => {
    const spawn = buildGrokAcpSpawnInput("/bin/grok", "/workspace", { XAI_API_KEY: "key" }, "auto");
    assert.equal(spawn.command, "/bin/grok");
    assert.equal(spawn.env?.GROK_OAUTH2_REFERRER, "t3code");
    assert.equal(spawn.env?.XAI_API_KEY, "key");
    assert.deepEqual(grokAcpRuntimeProcessOwnership("linux"), {
      ownDescendantProcessGroups: true,
      ownDetachedProcessGroup: true,
      processGroupPlatform: "linux",
    });
    assert.equal(grokAcpRuntimeProcessOwnership("darwin").ownDescendantProcessGroups, false);
  });

  it("uses Grok Build as the default model and validates advertised reasoning tokens", () => {
    assert.equal(resolveGrokAcpBaseModelId(undefined), "grok-build");
    assert.equal(resolveGrokAcpBaseModelId(" grok-4 "), "grok-4");
    assert.isTrue(isValidGrokReasoningEffortToken("high.reasoning-2"));
    assert.isFalse(isValidGrokReasoningEffortToken("../high"));
  });
  it.effect("applies a selected reasoning effort through Grok's session-model extension", () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly modelId: string; readonly meta: unknown }> = [];
      const model = yield* applyGrokAcpModelSelection({
        runtime: {
          setSessionModel: (modelId, meta) =>
            Effect.sync(() => {
              calls.push({ modelId, meta });
              return {};
            }),
        },
        currentModelId: "grok-4",
        currentReasoningEffort: "low",
        requestedModelId: "grok-4",
        requestedReasoningEffort: "high",
        mapError: (cause) => cause,
      });

      assert.equal(model, "grok-4");
      assert.deepEqual(calls, [{ modelId: "grok-4", meta: { reasoningEffort: "high" } }]);
    }),
  );
});
