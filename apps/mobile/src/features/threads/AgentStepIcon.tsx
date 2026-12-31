import {
  ACTIVITY_ICON_PATHS,
  activityIconStrokeWidth,
  type ThinkingIconStyle,
} from "@t3tools/client-runtime/activityIcons";
import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const ThemedSvg = withUniwind(Svg);

export type AgentStepGlyph = "thinking" | "video" | "audio" | "image";

interface StepIconProps {
  readonly size: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}

function StepIcon({
  glyph,
  size,
  color,
  colorClassName,
}: StepIconProps & { readonly glyph: keyof typeof ACTIVITY_ICON_PATHS }) {
  return (
    <ThemedSvg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={activityIconStrokeWidth(glyph)}
      strokeLinecap="round"
      strokeLinejoin="round"
      color={color}
      colorClassName={colorClassName}
      accessible={false}
    >
      <Path d={ACTIVITY_ICON_PATHS[glyph]} />
    </ThemedSvg>
  );
}

export function ThinkingIcon({
  style,
  ...props
}: StepIconProps & { readonly style?: ThinkingIconStyle }) {
  const { thinkingIcon } = useAppearancePreferences();
  return <StepIcon {...props} glyph={style ?? thinkingIcon} />;
}

export function AgentStepIcon({
  glyph,
  ...props
}: StepIconProps & { readonly glyph: AgentStepGlyph }) {
  return glyph === "thinking" ? <ThinkingIcon {...props} /> : <StepIcon {...props} glyph={glyph} />;
}
