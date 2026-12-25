import type { ReactNode } from "react";

export interface WorkShimmerProps {
  readonly active: boolean;
  readonly availableWidth: number;
  readonly contentStart: number;
  readonly contentWidth: number;
  /** Renders the row, once in its own color and, where the sweep is a second copy, highlighted. */
  readonly children: (highlighted: boolean) => ReactNode;
}
