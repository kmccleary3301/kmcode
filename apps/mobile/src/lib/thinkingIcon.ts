/** The mark beside an agent's thinking: Rodin's Thinker at three distances, or a brain. */
export const THINKING_ICON_STYLES = ["face", "bust", "statue", "brain"] as const;

export type ThinkingIconStyle = (typeof THINKING_ICON_STYLES)[number];

export function readThinkingIcon(value: unknown): ThinkingIconStyle | undefined {
  return THINKING_ICON_STYLES.find((style) => style === value);
}
