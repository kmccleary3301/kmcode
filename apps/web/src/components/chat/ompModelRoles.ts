import { msg } from "gt-react";
import type { ProviderModelRoleBinding, ServerProviderModel } from "@t3tools/contracts";
import type { MessageResolver } from "../../i18n/messages";

type OmpRoleMessage = Parameters<MessageResolver>[0];

export interface OmpRoleMeta {
  readonly label: OmpRoleMessage;
  readonly description: OmpRoleMessage;
  readonly fallback?: string;
}

export const OMP_ROLE_META: Partial<Record<string, OmpRoleMeta>> = {
  default: { label: msg("Default"), description: msg("Main session model") },
  smol: { label: msg("Fast"), description: msg("Quick, cheap work and compaction") },
  slow: { label: msg("Thinking"), description: msg("Deep-reasoning tier") },
  plan: { label: msg("Architect"), description: msg("Plan mode") },
  task: { label: msg("Subtask"), description: msg("Delegated subagent workers") },
  advisor: { label: msg("Advisor"), description: msg("Turn-by-turn watchdog"), fallback: "slow" },
  vision: { label: msg("Vision"), description: msg("Image inspection when the model can't see") },
  designer: { label: msg("Designer"), description: msg("UI and visual review agent") },
  commit: { label: msg("Commit"), description: msg("Commit messages and titles") },
  tiny: { label: msg("Tiny"), description: msg("Classifiers, titles, memory"), fallback: "smol" },
};

export function ompRoleLabel(role: string, resolve: MessageResolver): string {
  const label = OMP_ROLE_META[role]?.label;
  return label ? resolve(label) : role;
}

export function rolesByModel(
  roles: ReadonlyArray<ProviderModelRoleBinding>,
): Readonly<Record<string, ReadonlyArray<string>>> {
  const out: Record<string, Array<string>> = {};
  for (const binding of roles) {
    if (binding.model === null) continue;
    (out[binding.model] ??= []).push(binding.role);
  }
  return out;
}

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
