import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildRecentRank,
  leadWithRecentModels,
  mostRecentModels,
  recordRecentModel,
} from "./modelPickerRecents";

const ompInstance = ProviderInstanceId.make("omp");
const codexInstance = ProviderInstanceId.make("codex");
const catalog = [
  { instanceId: ompInstance, slug: "claude" },
  { instanceId: codexInstance, slug: "gpt" },
  { instanceId: ompInstance, slug: "haiku" },
];

describe("model picker recents", () => {
  it("moves a picked model to the front without duplicating its instance and slug", () => {
    const entries = recordRecentModel(
      [
        { provider: ompInstance, model: "claude", usedAt: 1 },
        { provider: codexInstance, model: "gpt", usedAt: 2 },
      ],
      ompInstance,
      "claude",
      3,
    );

    expect(entries).toEqual([
      { provider: ompInstance, model: "claude", usedAt: 3 },
      { provider: codexInstance, model: "gpt", usedAt: 2 },
    ]);
  });

  it("merges local and OMP usage, then limits the global and per-provider lists", () => {
    const rank = buildRecentRank(
      [
        { provider: ompInstance, model: "claude", usedAt: 10 },
        { provider: ompInstance, model: "haiku", usedAt: 5 },
      ],
      [{ provider: codexInstance, model: "gpt", usedAt: 20 }],
    );

    expect(mostRecentModels(catalog, rank, 2).map((model) => model.slug)).toEqual([
      "gpt",
      "claude",
    ]);
    expect(
      leadWithRecentModels(
        catalog.filter((model) => model.instanceId === ompInstance),
        rank,
        1,
      ).map((model) => model.slug),
    ).toEqual(["claude", "haiku"]);
  });
});
