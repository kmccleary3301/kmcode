import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { modelPickerModelKey } from "./modelPickerKeys";
import { modelPickerDuplicateSlugLabels } from "./ModelPickerContent";

const ompInstance = ProviderInstanceId.make("omp");
const piInstance = ProviderInstanceId.make("pi");

const haikuModels = [
  {
    instanceId: ompInstance,
    slug: "anthropic/claude-haiku-4-5",
    name: "Claude Haiku 4.5",
    shortName: "Haiku 4.5",
    subProvider: "anthropic",
  },
  {
    instanceId: ompInstance,
    slug: "anthropic/claude-haiku-4-5-20251001",
    name: "Claude Haiku 4.5",
    shortName: "Haiku 4.5",
    subProvider: "anthropic",
  },
] as const;

describe("modelPickerDuplicateSlugLabels", () => {
  it("shows distinct slugs when one provider has models with the same visible name", () => {
    const labels = modelPickerDuplicateSlugLabels(haikuModels, true);

    expect(labels.size).toBe(2);
    expect(labels.get(modelPickerModelKey(ompInstance, haikuModels[0].slug))).toBe(
      "claude-haiku-4-5",
    );
    expect(labels.get(modelPickerModelKey(ompInstance, haikuModels[1].slug))).toBe(
      "claude-haiku-4-5-20251001",
    );
  });

  it("does not label different provider instances or backends as duplicates", () => {
    const models = [
      ...haikuModels,
      {
        ...haikuModels[0],
        instanceId: piInstance,
      },
      {
        ...haikuModels[0],
        slug: "openai/claude-haiku-4-5",
        subProvider: "openai",
      },
    ];

    const labels = modelPickerDuplicateSlugLabels(models, true);
    expect(labels.size).toBe(2);
    expect(labels.has(modelPickerModelKey(piInstance, haikuModels[0].slug))).toBe(false);
    expect(labels.has(modelPickerModelKey(ompInstance, "openai/claude-haiku-4-5"))).toBe(false);
  });
});
