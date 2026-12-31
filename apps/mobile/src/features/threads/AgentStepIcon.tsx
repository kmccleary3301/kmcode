import { msg, type Msg } from "gt-react-native";
import type { ReactNode } from "react";
import type { ColorValue } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { withUniwind } from "uniwind";
import type { ThinkingIconStyle } from "../../lib/thinkingIcon";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const ThemedSvg = withUniwind(Svg);

/** What an agent does that no system symbol draws. Same marks as the desktop app. */
export type AgentStepGlyph = "thinking" | "video" | "audio";

interface StepIconProps {
  readonly size: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}

/** Rodin's Thinker at three distances, or a brain. */
const THINKING_DRAWINGS: Record<ThinkingIconStyle, ReactNode> = {
  face: (
    <>
      <Path d="M7.5 14.8C5.3 13.5 4 11 4 8.4 4 4.8 7.2 2 11 2s6.8 2.8 6.8 6.4l1.7 2.2a.95.95 0 0 1-.8 1.5h-.9v.9a1.5 1.5 0 0 1-1.5 1.5" />
      <Path d="M9.5 22l2.8-6.3a1.7 1.7 0 0 1 1.6-1h2.4a2.3 2.3 0 0 1 2.1 3.2L16.5 22" />
    </>
  ),
  bust: (
    <>
      <Circle cx={16} cy={6} r={4} />
      <Path d="M12 6.8C6 7 2 12.5 2 20.5" />
      <Path d="m8 13 4.7 8L17 14.2" />
      <Path d="M15.5 13.5H19" />
    </>
  ),
  statue: (
    <>
      <Circle cx={16.5} cy={4.5} r={2.5} />
      <Path d="M13.9 5.7C9.2 5.9 6.5 8.8 6.5 12.5A1.5 1.5 0 0 0 8 14h8.5a1.2 1.2 0 0 1 1 1.8L15 20.6a1 1 0 0 0 .9 1.4h2.6" />
      <Path d="m11.5 9.5 3.6 4.3 3-4.7" />
      <Path d="M6.3 17.5 4.5 22h7" />
    </>
  ),
  brain: (
    <>
      <Path d="M12 18V5" />
      <Path d="M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4" />
      <Path d="M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5" />
      <Path d="M17.997 5.125a4 4 0 0 1 2.526 5.77" />
      <Path d="M18 18a4 4 0 0 0 2-7.464" />
      <Path d="M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517" />
      <Path d="M6 18a4 4 0 0 1-2-7.464" />
      <Path d="M6.003 5.125a4 4 0 0 0-2.526 5.77" />
    </>
  ),
};

/** The thinking marks to choose from, in the order the settings show them. */
export const THINKING_ICONS: ReadonlyArray<{
  readonly id: ThinkingIconStyle;
  readonly label: string | Msg;
}> = [
  { id: "face", label: msg("Thinker, face and hand") },
  { id: "bust", label: msg("Thinker, leaning") },
  { id: "statue", label: msg("Thinker, whole statue") },
  { id: "brain", label: msg("Brain") },
];

function StepIcon(props: StepIconProps & { readonly children: ReactNode }) {
  return (
    <ThemedSvg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      color={props.color}
      colorClassName={props.colorClassName}
      accessible={false}
    >
      {props.children}
    </ThemedSvg>
  );
}

export function ThinkingIcon({
  style,
  ...props
}: StepIconProps & { readonly style?: ThinkingIconStyle }) {
  const { thinkingIcon } = useAppearancePreferences();
  return <StepIcon {...props}>{THINKING_DRAWINGS[style ?? thinkingIcon]}</StepIcon>;
}

export function AgentStepIcon({
  glyph,
  ...props
}: StepIconProps & { readonly glyph: AgentStepGlyph }) {
  if (glyph === "thinking") return <ThinkingIcon {...props} />;
  return (
    <StepIcon {...props}>
      {glyph === "video" ? (
        <>
          <Circle cx={6} cy={6.5} r={3.5} />
          <Circle cx={14} cy={7.5} r={2.5} />
          <Path d="M4 13h10.5a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H4a1.5 1.5 0 0 1-1.5-1.5v-4A1.5 1.5 0 0 1 4 13z" />
          <Path d="M20 14.5l1.5-1M20 18.5l1.5 1" />
        </>
      ) : (
        <>
          <Path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0" />
          <Path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4" />
        </>
      )}
    </StepIcon>
  );
}
