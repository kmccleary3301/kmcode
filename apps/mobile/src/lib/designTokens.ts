export const MOBILE_SHAPE = {
  group: { ios: 20, android: 20 },
  sheet: 28,
  toast: 28,
  glass: 32,
} as const;

/** Android headers are opaque, so without this a scrolled line ends in a hard cut below them. */
export const SCROLL_EDGE_FADE = { start: 16, end: 0 } as const;

export const MOBILE_MOTION = {
  press: 100,
  settle: 400,
  adjust: 120,
  enter: 250,
  exit: 160,
  swap: 180,
  appear: 280,
  stagger: 45,
  staggerLimit: 4,
  rise: 6,
  travel: 3,
  blur: 2,
} as const;
