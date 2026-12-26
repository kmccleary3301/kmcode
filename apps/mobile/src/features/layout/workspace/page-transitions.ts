export type PageTransitions = "smooth" | "instant";

export function readPageTransitions(value: unknown): PageTransitions {
  return value === "instant" ? "instant" : "smooth";
}

export function pageTransitionsEnabled(
  ready: boolean,
  reduced: boolean,
  motion: string,
  pages: PageTransitions,
) {
  return ready && !reduced && motion !== "immediate" && pages === "smooth";
}
