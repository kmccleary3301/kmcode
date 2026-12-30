/**
 * Measured from the Claude app: 15 for what you read, 13 for labels, 12 for captions. Color carries
 * the rest of the rank.
 */
export const MOBILE_TYPOGRAPHY = {
  micro: { fontSize: 11, lineHeight: 15 },
  caption: { fontSize: 12, lineHeight: 17 },
  label: { fontSize: 13, lineHeight: 18 },
  footnote: { fontSize: 14, lineHeight: 20 },
  body: { fontSize: 15, lineHeight: 22 },
  headline: { fontSize: 17, lineHeight: 23 },
  title: { fontSize: 21, lineHeight: 27 },
  largeTitle: { fontSize: 24, lineHeight: 30 },
  display: { fontSize: 30, lineHeight: 36 },
} as const;

export const MOBILE_CODE_SURFACE = {
  rowHeight: 22,
  gutterWidth: 46,
  codePadding: 7,
  textVerticalInset: 2,
  fontSize: 12,
  lineNumberFontSize: 11,
} as const;

/** Class names share the same scaled CSS variables as native text roles. */
export const MOBILE_TEXT_CLASSES = {
  micro: "text-3xs",
  caption: "text-2xs",
  label: "text-xs",
  footnote: "text-sm",
  body: "text-base",
  headline: "text-lg",
  title: "text-xl",
  largeTitle: "text-2xl",
  display: "text-3xl",
} as const satisfies Record<keyof typeof MOBILE_TYPOGRAPHY, string>;

/** Code reads tighter than prose, so it does not take the reply's line height. */
export function codeLineHeight(fontSize: number): number {
  return Math.round(fontSize * 0.9 * 1.5);
}
