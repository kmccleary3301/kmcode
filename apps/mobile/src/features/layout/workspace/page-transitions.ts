export type PageTransitions = "smooth" | "instant";

export function readPageTransitions(value: unknown): PageTransitions {
  return value === "instant" ? "instant" : "smooth";
}

/** Percent of the normal speed. */
export const PAGE_SPEED = { min: 50, max: 200, step: 10, normal: 100 } as const;

export function readPageSpeed(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(PAGE_SPEED.max, Math.max(PAGE_SPEED.min, Math.round(value)))
    : PAGE_SPEED.normal;
}

/**
 * One page for another in the same place, in ms at normal speed. The old one is mostly gone before
 * the new one can be read. `SessionFade.kt` and `rns_fade_in.xml` have the same times.
 */
export const PAGE_FADE = { out: 220, wait: 80, in: 360 } as const;

export function pageTransitionsEnabled(
  ready: boolean,
  reduced: boolean,
  motion: string,
  pages: PageTransitions,
) {
  return ready && !reduced && motion !== "immediate" && pages === "smooth";
}
