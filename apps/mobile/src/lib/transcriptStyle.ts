export const TRANSCRIPT_STYLES = ["minimal", "minimal-plus", "km", "terminal"] as const;

export type TranscriptStyle = (typeof TRANSCRIPT_STYLES)[number];

export function readTranscriptStyle(value: unknown): TranscriptStyle | undefined {
  return TRANSCRIPT_STYLES.find((style) => style === value);
}
