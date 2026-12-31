import { useEffect, useEffectEvent, useMemo, useState } from "react";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { toolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { TranscriptStyle } from "../../lib/transcriptStyle";

/** Only inspect visible calls in this turn. Never fetch hidden tool output. */
export function recentTranscriptTools(
  rows: ReadonlyArray<ThreadFeedEntry>,
  runId: RunId | null,
  style: TranscriptStyle,
  open: readonly string[],
): readonly string[] {
  if (runId === null || style === "minimal") return [];
  const limit = style === "minimal-plus" ? 2 : 1;
  const ids: string[] = [];
  for (let index = rows.length - 1; index >= 0 && ids.length < limit; index--) {
    const row = rows[index]!;
    if (row.type === "run-fold" && row.runId === runId) break;
    if (row.type !== "activity-group" || row.runId !== runId) continue;
    const step = row.activities[0];
    if (!step?.canExpand || step.prominent || step.groupedToolDetail) continue;
    if (style === "km" && step.lifecycleStatus !== "inProgress") continue;
    // A busy JS thread can see several steps in one commit. Never insert a new
    // panel above prose already on screen, or backfill a skipped tool in Minimal+.
    if (!step.live && !open.includes(step.id)) continue;
    // File edits without a diff fall back to the raw event. Leave those on demand.
    const item = step.projectedItem.item;
    if (
      toolGroupAction(step.workEntry) === "command" ||
      (item.type === "file_change" && item.diffStr?.trim())
    ) {
      ids.push(step.id);
    }
  }
  return ids;
}

// `moves` counts the changes that make the transcript jump to a new end.
// A tool superseded before a reader can see it should never open or subscribe to output.
// Depend on the IDs, not the changing array of transcript rows or text deltas.
export function useTranscriptDisclosures(
  rows: ReadonlyArray<ThreadFeedEntry>,
  runId: RunId | null,
  style: TranscriptStyle,
  manual: Record<string, boolean>,
  following: boolean,
  /** Whether the reader can see the transcript yet. Until then it opens as it will stay. */
  shown: boolean,
  /** Returns whether it eases the rows itself. */
  beforeClose: (key: string) => boolean,
) {
  const [{ open, moves }, setOpen] = useState({ open: NONE, moves: 0 });
  const [first, second] = recentTranscriptTools(rows, runId, style, open);
  // Swap the entire group together. Collapsing immediately and opening its successor
  // after the dwell makes the transcript reverse direction between commands.
  const apply = useEffectEvent((latest?: string, previous?: string) => {
    if (!following || latest !== first || previous !== second) return;
    const closing = open.find((id) => id !== first && id !== second && manual[id] === undefined);
    const eased = closing !== undefined && beforeClose(closing);
    setOpen({ open: ids(first, second), moves: eased ? moves : moves + 1 });
  });
  const changed = first !== open[0] || second !== open[1];
  if (changed && !shown) setOpen({ open: ids(first, second), moves });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- defer disclosure until the target is stable and the reader is following again
  useEffect(() => {
    if (!following || !changed) return;
    // A quick command, or one that waits for approval, is gone again before its output opens.
    let frame: number | undefined;
    const timer = setTimeout(() => {
      frame = requestAnimationFrame(() => apply(first, second));
    }, DWELL_MS);
    return () => {
      clearTimeout(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [changed, first, second, following]);
  const expanded = useMemo(() => {
    if (style === "minimal" || open.length === 0) return manual;
    const expanded = { ...manual };
    for (const id of open) {
      if (manual[id] === undefined) expanded[id] = true;
    }
    return expanded;
  }, [manual, open, style]);
  return { expanded, moves };
}

const NONE: readonly string[] = [];
const DWELL_MS = 500;

function ids(first: string | undefined, second: string | undefined): readonly string[] {
  return first === undefined ? NONE : second === undefined ? [first] : [first, second];
}
