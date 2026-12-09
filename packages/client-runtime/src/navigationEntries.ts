export const OPTIONAL_NAVIGATION_ENTRIES = ["pullRequests", "usage"] as const;

export type OptionalNavigationEntry = (typeof OPTIONAL_NAVIGATION_ENTRIES)[number];

export const NAVIGATION_ENTRY_LABELS: Record<OptionalNavigationEntry, string> = {
  pullRequests: "Pull Requests",
  usage: "Usage",
};
