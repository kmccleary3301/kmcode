export const SIDEBAR_ROW_LINES = ["top", "middle", "bottom", "hidden"] as const;
export type SidebarRowLine = (typeof SIDEBAR_ROW_LINES)[number];
export type SidebarRowVisibleLine = Exclude<SidebarRowLine, "hidden">;

// These ids are persisted in ClientSettings; rename only with a settings migration.
export const SIDEBAR_ROW_ITEMS = [
  { id: "projectIcon", label: "Project icon" },
  { id: "projectName", label: "Project name" },
  { id: "title", label: "Thread title" },
  { id: "time", label: "Activity time" },
  { id: "branch", label: "Branch" },
  { id: "terminals", label: "Running terminals" },
  { id: "pullRequest", label: "Pull request" },
  { id: "diff", label: "Change counts" },
  { id: "environment", label: "Remote machine" },
  { id: "agents", label: "Provider icons" },
] as const;

export type SidebarRowItemId = (typeof SIDEBAR_ROW_ITEMS)[number]["id"];
export type SidebarRowLayout = Readonly<Record<SidebarRowLine, ReadonlyArray<SidebarRowItemId>>>;
export type StoredSidebarRowLayout = Readonly<Record<string, ReadonlyArray<string>>>;

function isSidebarRowItemId(value: string): value is SidebarRowItemId {
  return SIDEBAR_ROW_ITEMS.some(({ id }) => id === value);
}

const DEFAULT_STORED_LAYOUT = {
  top: ["projectIcon", "projectName", "time"],
  middle: ["title"],
  bottom: ["branch", "terminals", "pullRequest", "diff", "environment", "agents"],
  hidden: [],
} as const satisfies SidebarRowLayout;

/** Resolve partial or older settings without dropping newly added row items. */
export function resolveSidebarRowLayout(stored: StoredSidebarRowLayout): SidebarRowLayout {
  const layout: Record<SidebarRowLine, SidebarRowItemId[]> = {
    top: [],
    middle: [],
    bottom: [],
    hidden: [],
  };
  const placed = new Set<SidebarRowItemId>();
  const hasStoredLayout = SIDEBAR_ROW_LINES.some((line) => (stored[line]?.length ?? 0) > 0);

  const place = (line: SidebarRowLine, value: string) => {
    if (!isSidebarRowItemId(value)) return;
    const id = value;
    if (placed.has(id)) return;
    placed.add(id);
    layout[id === "title" && line === "hidden" ? "middle" : line].push(id);
  };

  for (const line of SIDEBAR_ROW_LINES) {
    for (const value of (hasStoredLayout ? stored[line] : DEFAULT_STORED_LAYOUT[line]) ?? []) {
      place(line, value);
    }
  }

  for (const line of SIDEBAR_ROW_LINES) {
    for (const id of DEFAULT_STORED_LAYOUT[line]) {
      if (!placed.has(id)) place(line, id);
    }
  }

  return layout;
}

export const DEFAULT_SIDEBAR_ROW_LAYOUT = resolveSidebarRowLayout({});

export function isDefaultSidebarRowLayout(layout: SidebarRowLayout): boolean {
  return SIDEBAR_ROW_LINES.every(
    (line) =>
      layout[line].length === DEFAULT_SIDEBAR_ROW_LAYOUT[line].length &&
      layout[line].every((id, index) => id === DEFAULT_SIDEBAR_ROW_LAYOUT[line][index]),
  );
}

/** The default saves as an empty record, so future default changes reach untouched clients. */
export function storedSidebarRowLayout(layout: SidebarRowLayout): StoredSidebarRowLayout {
  if (isDefaultSidebarRowLayout(layout)) return {};
  return {
    top: [...layout.top],
    middle: [...layout.middle],
    bottom: [...layout.bottom],
    hidden: [...layout.hidden],
  };
}

export function moveSidebarRowItem(
  layout: SidebarRowLayout,
  id: SidebarRowItemId,
  line: SidebarRowLine,
  index: number,
): SidebarRowLayout {
  if (id === "title" && line === "hidden") return layout;
  const currentLine = SIDEBAR_ROW_LINES.find((candidate) => layout[candidate].includes(id));
  if (!currentLine) return layout;

  const next: Record<SidebarRowLine, SidebarRowItemId[]> = {
    top: [...layout.top],
    middle: [...layout.middle],
    bottom: [...layout.bottom],
    hidden: [...layout.hidden],
  };
  next[currentLine] = next[currentLine].filter((item) => item !== id);
  const destination = next[line];
  destination.splice(Math.max(0, Math.min(index, destination.length)), 0, id);
  return next;
}

export function moveSidebarRowItemWithinLine(
  layout: SidebarRowLayout,
  id: SidebarRowItemId,
  direction: -1 | 1,
): SidebarRowLayout {
  const line = SIDEBAR_ROW_LINES.find((candidate) => layout[candidate].includes(id));
  if (!line) return layout;
  const index = layout[line].indexOf(id);
  const targetIndex = index + direction;
  if (targetIndex < 0 || targetIndex >= layout[line].length) return layout;
  return moveSidebarRowItem(layout, id, line, targetIndex);
}

/** An item without row-specific content can fold with the compact metadata line. */
export function resolveSidebarRowLineItems(
  layout: SidebarRowLayout,
  shouldFoldBottom: boolean,
): Record<SidebarRowVisibleLine, ReadonlyArray<SidebarRowItemId> | null> {
  const rows: Record<SidebarRowVisibleLine, SidebarRowItemId[] | null> = {
    top: [...layout.top],
    middle: [...layout.middle],
    bottom: shouldFoldBottom ? null : [...layout.bottom],
  };
  if (!shouldFoldBottom) return rows;

  const titleLine = SIDEBAR_ROW_LINES.find(
    (line): line is SidebarRowVisibleLine => line !== "hidden" && layout[line].includes("title"),
  );
  if (!titleLine) return rows;
  const foldedItems = layout.bottom.filter((id) => id === "environment" || id === "agents");
  rows[titleLine] = [...(rows[titleLine] ?? []), ...foldedItems];
  return rows;
}
