import type { TranscriptStyle } from "@t3tools/contracts/settings";
import { createContext } from "react";

/** Presentation mode for the transcript's layout and Markdown renderer. */
export const TranscriptStyleCtx = createContext<TranscriptStyle>("minimal");
