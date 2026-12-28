import { MINIMAL_WORK_ROW_HEIGHT, THREAD_WORK_ROW_MIN_HEIGHT } from "../../lib/layout";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";

// Content-driven rows must be measured by LegendList: returning a fixed size
// makes the list skip native measurement entirely. One that is off by a few dp leaves a gap
// under the row, and the native page then waits for a row it takes to be missing.
const TURN_FOLD_HEIGHT = 42;
const WORK_GROUP_TOGGLE_HEIGHT = THREAD_WORK_ROW_MIN_HEIGHT;

export function resolveThreadFeedFixedItemSize(
  entryType: ThreadFeedEntry["type"],
  minimal = false,
): number | undefined {
  switch (entryType) {
    case "run-fold":
      return minimal ? 44 : TURN_FOLD_HEIGHT;
    case "work-toggle":
      return minimal ? MINIMAL_WORK_ROW_HEIGHT : WORK_GROUP_TOGGLE_HEIGHT;
    case "activity-group":
    case "message":
      return undefined;
  }
}

// A long fold recycles the entire area below the opener. Holding all the new
// cells at zero opacity while the list measures would leave that area blank.
export function foldFillsViewport(
  rows: readonly { readonly id: string }[],
  anchorIndex: number,
  before: ReadonlyMap<string, number>,
  availableHeight: number,
  rowHeight: number,
): boolean {
  if (availableHeight <= 0 || rowHeight <= 0) return false;
  const count = Math.ceil(availableHeight / rowHeight);
  if (anchorIndex + count >= rows.length) return false;
  for (let index = anchorIndex + 1; index <= anchorIndex + count; index++) {
    if (before.has(rows[index]!.id)) return false;
  }
  return true;
}
