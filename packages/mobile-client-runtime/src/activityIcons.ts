import { msg } from "gt-i18n";

export { ACTIVITY_ICON_PATHS, activityIconStrokeWidth } from "@t3tools/shared/activityIcons";

export const THINKING_ICONS = [
  { id: "tilted", label: msg("Tilted square face") },
  { id: "skeptical", label: msg("Skeptical face") },
  { id: "raised-brow", label: msg("Raised eyebrow") },
  { id: "face", label: msg("Thinker, face and hand") },
  { id: "bust", label: msg("Thinker, leaning") },
  { id: "statue", label: msg("Thinker, whole statue") },
  { id: "brain", label: msg("Brain") },
] as const;

export type ThinkingIconStyle = (typeof THINKING_ICONS)[number]["id"];
export const DEFAULT_THINKING_ICON = "tilted" satisfies ThinkingIconStyle;

export function readThinkingIcon(value: unknown): ThinkingIconStyle | undefined {
  return THINKING_ICONS.find(({ id }) => id === value)?.id;
}
