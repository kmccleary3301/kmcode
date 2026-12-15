import type { TranscriptStyle } from "@t3tools/contracts/settings";
import { createContext } from "react";

/** Presentation mode for transcript rows; row content stays identical in every style. */
export const TranscriptStyleCtx = createContext<TranscriptStyle>("minimal");
