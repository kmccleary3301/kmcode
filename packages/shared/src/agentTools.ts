import type { ProjectId, ServerSettings, ThreadToolOverrides } from "@t3tools/contracts";

import { resolveProjectSettings } from "./projectSettings.ts";

const switchesEqual = (
  left: Readonly<Record<string, boolean>> | undefined,
  right: Readonly<Record<string, boolean>> | undefined,
): boolean => {
  const entries = Object.entries(left ?? {});
  const other = right ?? {};
  return (
    entries.length === Object.keys(other).length &&
    entries.every(([name, on]) => Object.hasOwn(other, name) && other[name] === on)
  );
};

/** Equal overrides regardless of key order; absent and empty read alike. */
export function threadToolOverridesEqual(
  left: ThreadToolOverrides | undefined,
  right: ThreadToolOverrides | undefined,
): boolean {
  return (
    switchesEqual(left?.mcpServers, right?.mcpServers) && switchesEqual(left?.skills, right?.skills)
  );
}
type EffectiveTools = Pick<ServerSettings, "disabledSkills" | "mcpServers">;

export function applyThreadToolOverrides<Tools extends EffectiveTools>(
  effective: Tools,
  overrides: ThreadToolOverrides | undefined,
): Tools {
  const servers = overrides?.mcpServers ?? {};
  const skills = overrides?.skills ?? {};
  if (Object.keys(servers).length === 0 && Object.keys(skills).length === 0) return effective;
  const mcpServers = { ...effective.mcpServers };
  for (const [name, enabled] of Object.entries(servers)) {
    const server = mcpServers[name];
    if (server !== undefined) mcpServers[name] = { ...server, enabled };
  }
  const disabled = new Map(
    effective.disabledSkills.map((name) => [name.toLowerCase(), name] as const),
  );
  for (const [name, enabled] of Object.entries(skills)) {
    if (enabled) disabled.delete(name.toLowerCase());
    else disabled.set(name.toLowerCase(), name);
  }
  return { ...effective, mcpServers, disabledSkills: [...disabled.values()] };
}

export function resolveThreadAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
  overrides?: ThreadToolOverrides,
): EffectiveTools {
  return applyThreadToolOverrides(resolveProjectSettings(settings, projectId).settings, overrides);
}
export function withThreadToolOverride(
  overrides: ThreadToolOverrides | undefined,
  kind: keyof ThreadToolOverrides,
  name: string,
  on: boolean,
  settingsEnabled: boolean,
): ThreadToolOverrides {
  const matches = (key: string) =>
    kind === "skills" ? key.toLowerCase() === name.toLowerCase() : key === name;
  const rest = Object.fromEntries(
    Object.entries(overrides?.[kind] ?? {}).filter(([key]) => !matches(key)),
  );
  const switches = on === settingsEnabled ? rest : { ...rest, [name]: on };
  const { [kind]: _kind, ...others } = overrides ?? {};
  return Object.keys(switches).length === 0 ? others : { ...others, [kind]: switches };
}
