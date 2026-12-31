import type { ThinkingIconStyle } from "@t3tools/contracts/settings";
import { BrainIcon, createLucideIcon, type LucideIcon, type LucideProps } from "lucide-react";
import { msg } from "gt-react";
import { useClientSettings } from "~/hooks/useSettings";

/** Rodin's Thinker, close up: his face in profile with the chin on the back of his hand. */
const ThinkerFaceIcon = createLucideIcon("thinker-face", [
  [
    "path",
    {
      d: "M7.500 14.800C5.300 13.500 4 11 4 8.400 4 4.800 7.200 2 11 2s6.800 2.800 6.800 6.400l1.700 2.200a.95.95 0 0 1-.8 1.500h-.9v.9a1.500 1.500 0 0 1-1.500 1.500",
      key: "head",
    },
  ],
  [
    "path",
    {
      d: "M9.500 22l2.800-6.300a1.700 1.700 0 0 1 1.600-1h2.400a2.300 2.300 0 0 1 2.100 3.200L16.500 22",
      key: "hand",
    },
  ],
]);

/** Head, back and the arm that holds it up. */
const ThinkerBustIcon = createLucideIcon("thinker-bust", [
  ["circle", { cx: "16", cy: "6", r: "4", key: "head" }],
  ["path", { d: "M12 6.800C6 7 2 12.500 2 20.500", key: "back" }],
  ["path", { d: "m8 13 4.700 8L17 14.200", key: "arm" }],
  ["path", { d: "M15.500 13.500H19", key: "hand" }],
]);

/** The whole statue, seated on its rock. */
const ThinkerStatueIcon = createLucideIcon("thinker-statue", [
  ["circle", { cx: "16.500", cy: "4.500", r: "2.500", key: "head" }],
  [
    "path",
    {
      d: "M13.900 5.700C9.200 5.900 6.500 8.800 6.500 12.500A1.500 1.500 0 0 0 8 14h8.500a1.200 1.200 0 0 1 1 1.800L15 20.600a1 1 0 0 0 .9 1.400h2.600",
      key: "body",
    },
  ],
  ["path", { d: "m11.500 9.500 3.600 4.300 3-4.700", key: "arm" }],
  ["path", { d: "M6.300 17.500 4.500 22h7", key: "rock" }],
]);

/** An old film projector: two reels, the body and its light. */
export const ProjectorReelsIcon = createLucideIcon("projector-reels", [
  ["circle", { cx: "6", cy: "6.500", r: "3.500", key: "reel" }],
  ["circle", { cx: "14", cy: "7.500", r: "2.500", key: "small-reel" }],
  [
    "path",
    {
      d: "M4 13h10.500a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H4a1.500 1.500 0 0 1-1.500-1.500v-4A1.500 1.500 0 0 1 4 13z",
      key: "body",
    },
  ],
  ["path", { d: "M20 14.500l1.500-1M20 18.500l1.500 1", key: "light" }],
]);

export const THINKING_ICONS: Record<
  ThinkingIconStyle,
  { readonly label: string; readonly Icon: LucideIcon }
> = {
  face: { label: msg("Thinker, face and hand"), Icon: ThinkerFaceIcon },
  bust: { label: msg("Thinker, leaning"), Icon: ThinkerBustIcon },
  statue: { label: msg("Thinker, whole statue"), Icon: ThinkerStatueIcon },
  brain: { label: msg("Brain"), Icon: BrainIcon },
};

/** The mark beside "Thinking" and "Thought", as chosen in Appearance. */
export function ThinkingIcon(props: LucideProps) {
  const { Icon } = THINKING_ICONS[useClientSettings((settings) => settings.thinkingIcon)];
  return <Icon {...props} />;
}
