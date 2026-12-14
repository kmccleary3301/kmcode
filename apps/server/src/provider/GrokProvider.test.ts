import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defaultAcpInitializeResult } from "@t3tools/provider-acp/testing";

import { GrokSettings } from "./GrokSettings.ts";
import {
  buildGrokModelCapabilities,
  buildGrokModelsFromSessionModelState,
  buildInitialGrokProviderSnapshot,
  grokSlashCommandsFromInitialize,
  parseGrokModelsCliOutput,
} from "./GrokProvider.ts";
import { GROK_DEFAULT_MODEL_SLUG } from "./acp/GrokAcpSupport.ts";

const decodeGrokSettings = Schema.decodeSync(GrokSettings);

describe("Grok model discovery", () => {
  it("reads CLI authentication and model defaults", () => {
    const result = parseGrokModelsCliOutput(
      ["Available models:", "- grok-4 (default)", "You are logged in with grok.com."].join("\n"),
    );

    assert.isTrue(result.authenticated);
    assert.deepEqual(
      result.models.map((model) => ({
        slug: model.slug,
        name: model.name,
        isDefault: model.isDefault,
      })),
      [{ slug: "grok-4", name: "Grok 4", isDefault: true }],
    );
  });
  it("distinguishes logged-out and unrecognized CLI output", () => {
    assert.isFalse(parseGrokModelsCliOutput("You are not authenticated.").authenticated);
    assert.isNull(parseGrokModelsCliOutput("Grok CLI ready").authenticated);
  });

  it("filters ACP control commands while preserving available native commands", () => {
    const commands = grokSlashCommandsFromInitialize({
      protocolVersion: 1,
      _meta: {
        availableCommands: [
          { name: "compact", description: "Compress history", input: { hint: "what to preserve" } },
          { name: "always-approve", description: "Skip prompts", input: { hint: "on|off" } },
          { name: "context", description: "Show context", input: null },
          { name: "session-info", description: "Show session details" },
          { name: "deep-research", description: "Research a topic", input: { hint: "<query>" } },
          null,
          { name: "broken", description: 42 },
        ],
      },
    });

    assert.deepEqual(
      commands.map((command) => command.name),
      ["compact", "session-info", "deep-research"],
    );
    assert.deepEqual(commands[2]?.input, { hint: "<query>" });
    assert.deepEqual(
      grokSlashCommandsFromInitialize(defaultAcpInitializeResult()).map((command) => command.name),
      ["compact"],
    );
  });

  it("uses the ACP current model and exposes advertised reasoning choices", () => {
    const models = buildGrokModelsFromSessionModelState({
      currentModelId: "grok-4",
      availableModels: [
        {
          modelId: "grok-4",
          name: "Grok 4",
          _meta: {
            supportsReasoningEffort: true,
            reasoningEffort: "high",
            reasoningEfforts: [
              { value: "low", label: "Low" },
              { value: "high", label: "High" },
            ],
          },
        },
      ],
    });

    assert.equal(models.length, 1);
    assert.deepEqual(models[0], {
      slug: "grok-4",
      name: "Grok 4",
      isCustom: false,
      isDefault: true,
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "High" },
            ],
            currentValue: "high",
          },
        ],
      },
    });
  });

  it("rejects unsafe effort tokens and reports no capabilities when reasoning is absent", () => {
    assert.deepEqual(
      buildGrokModelCapabilities({
        _meta: {
          supportsReasoningEffort: true,
          reasoningEffort: "../secret",
          reasoningEfforts: [
            { value: "high" },
            { value: "../secret" },
            { id: "low", label: "Low" },
          ],
        },
      }),
      {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "high", label: "high" },
              { id: "low", label: "Low" },
            ],
          },
        ],
      },
    );
    assert.deepEqual(buildGrokModelCapabilities({}), { optionDescriptors: [] });
  });

  it.effect("keeps Grok Build available when the provider is disabled", () =>
    Effect.gen(function* () {
      const snapshot = yield* buildInitialGrokProviderSnapshot(
        decodeGrokSettings({ enabled: false }),
      );
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        [GROK_DEFAULT_MODEL_SLUG],
      );
    }),
  );
  it.effect("is opt-in by default", () =>
    Effect.gen(function* () {
      const snapshot = yield* buildInitialGrokProviderSnapshot(decodeGrokSettings({}));

      assert.isFalse(snapshot.enabled);
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        [GROK_DEFAULT_MODEL_SLUG],
      );
    }),
  );

  it.effect("starts an enabled provider with a pending status", () =>
    Effect.gen(function* () {
      const snapshot = yield* buildInitialGrokProviderSnapshot(
        decodeGrokSettings({ enabled: true }),
      );

      assert.isTrue(snapshot.enabled);
      assert.equal(snapshot.message, "Checking Grok CLI availability...");
    }),
  );
});
