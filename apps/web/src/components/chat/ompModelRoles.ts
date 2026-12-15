import type { ServerProviderModel } from "@t3tools/contracts";

/** Thinking suffixes OMP accepts for role bindings. */
export const OMP_THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Prefer model-advertised levels; keep the OMP set available for older catalogs. */
export function thinkingLevelsForModel(
  model: ServerProviderModel | undefined,
): ReadonlyArray<string> {
  const descriptor = model?.capabilities?.optionDescriptors?.find(
    (option) => option.id === "thinkingLevel",
  );
  if (descriptor?.type === "select") {
    const levels = descriptor.options
      .map((option) => option.id)
      .filter((id) => id !== "off" && id !== "none");
    if (levels.length > 0) return levels;
  }
  return OMP_THINKING_LEVELS;
}
