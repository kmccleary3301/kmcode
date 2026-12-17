import type { TranscriptStyle } from "@t3tools/contracts/settings";
import { msg } from "gt-react";
import { createContext } from "react";

/** Presentation style stamped on the transcript root as `data-transcript-style`. */
export const TranscriptStyleCtx = createContext<TranscriptStyle>("minimal");

export const TRANSCRIPT_STYLE_OPTIONS: Record<
  TranscriptStyle,
  { readonly label: string; readonly description: string }
> = {
  minimal: {
    label: msg("Minimal"),
    description: msg(
      "Cursor and Codex desktop look: one muted line per step, opened only on click.",
    ),
  },
  "minimal-plus": {
    label: msg("Minimal+"),
    description: msg(
      "Minimal, plus edits, commands and subagents open while they run; the latest few stay open until work moves on.",
    ),
  },
  km: {
    label: msg("KM"),
    description: msg("Minimal, plus edits, writes, commands and code cells open while they run."),
  },
  terminal: {
    label: msg("Terminal"),
    description: msg(
      "Oh My Pi's terminal look: monospace, its glyphs and colours, framed tool output.",
    ),
  },
};
