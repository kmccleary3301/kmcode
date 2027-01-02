import type { ThinkingIconStyle } from "@t3tools/contracts/settings";
import { ACTIVITY_ICON_PATHS, activityIconStrokeWidth } from "@t3tools/shared/activityIcons";
import type { ToolMediaKind } from "@t3tools/shared/toolMedia";
import { EarIcon, createLucideIcon, type LucideIcon, type LucideProps } from "lucide-react";
import { msg } from "gt-react";
import { useClientSettings } from "~/hooks/useSettings";

function activityIcon(id: keyof typeof ACTIVITY_ICON_PATHS, name = `thinker-${id}`) {
  return createLucideIcon(name, [
    [
      "path",
      { d: ACTIVITY_ICON_PATHS[id], strokeWidth: String(activityIconStrokeWidth(id)), key: id },
    ],
  ]);
}

export const StackedPhotosIcon = activityIcon("image", "stacked-photos");
export const VideoViewerIcon = activityIcon("video", "video-viewer");

export const MEDIA_STEP_ICONS: Record<ToolMediaKind, LucideIcon> = {
  image: StackedPhotosIcon,
  video: VideoViewerIcon,
  audio: EarIcon,
};

export const THINKING_ICONS: Record<
  ThinkingIconStyle,
  { readonly label: string; readonly Icon: LucideIcon }
> = {
  tilted: { label: msg("Tilted square face"), Icon: activityIcon("tilted") },
  skeptical: { label: msg("Skeptical face"), Icon: activityIcon("skeptical") },
  "raised-brow": { label: msg("Raised eyebrow"), Icon: activityIcon("raised-brow") },
  face: { label: msg("Thinker, face and hand"), Icon: activityIcon("face") },
  bust: { label: msg("Thinker, leaning"), Icon: activityIcon("bust") },
  statue: { label: msg("Thinker, whole statue"), Icon: activityIcon("statue") },
  brain: { label: msg("Brain"), Icon: activityIcon("brain") },
};

export function ThinkingIcon(props: LucideProps) {
  const { Icon } = THINKING_ICONS[useClientSettings((settings) => settings.thinkingIcon)];
  return <Icon {...props} />;
}
