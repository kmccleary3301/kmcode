import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";

import type { ThreadListRowItem } from "./threadList";

export type ThreadInboxSectionKind = "unsent" | "needs-you" | "recent";

/** The label above a run of rows. Unlike a shelf header it does not collapse. */
export interface ThreadInboxSectionItem {
  readonly type: "list-section";
  readonly key: `list-section:${ThreadInboxSectionKind}`;
  readonly kind: ThreadInboxSectionKind;
  readonly count: number;
}

export type ThreadInboxListItem = ThreadListRowItem | ThreadInboxSectionItem;

const BLOCKED_ON_YOU: ReadonlySet<string> = new Set(["approval", "input", "action", "request"]);

// A grouped row draws its group's rail, so it stays with its group.
const needsYou = (item: ThreadListRowItem) =>
  item.type === "list-thread" &&
  item.item.outline === undefined &&
  BLOCKED_ON_YOU.has(resolveThreadListRowStatus(item.item.thread));

/**
 * Puts the threads blocked on you first, then the working ones, then the rest. The shared layout
 * lists the working shelf after every active thread, which on a phone is often off the screen.
 */
export function arrangeInboxSections(
  items: ReadonlyArray<ThreadListRowItem>,
): ReadonlyArray<ThreadInboxListItem> {
  // Its own row, so the label stays put when the first unsent task leaves.
  const unsentCount = items.filter((item) => item.type === "list-pending").length;
  const unsent =
    unsentCount === 0
      ? []
      : [
          {
            type: "list-section",
            key: "list-section:unsent",
            kind: "unsent",
            count: unsentCount,
          } as const,
        ];
  const plain = unsentCount === 0 ? items : [...unsent, ...items];
  if (items.some((item) => item.type === "list-project-folder")) return plain;
  const parkedIndex = items.findIndex(
    (item) => item.type === "list-snoozed-shelf" || item.type === "list-settled-shelf",
  );
  const live = parkedIndex < 0 ? items : items.slice(0, parkedIndex);
  const workingIndex = live.findIndex((item) => item.type === "list-working-shelf");
  const working = workingIndex < 0 ? [] : live.slice(workingIndex);
  const active = workingIndex < 0 ? live : live.slice(0, workingIndex);
  const pending = active.filter((item) => item.type === "list-pending");
  const blocked = active.filter(needsYou);
  if (blocked.length === 0 && working.length === 0) return plain;
  const rest = active.filter((item) => item.type !== "list-pending" && !needsYou(item));
  const restCount = rest.filter((item) => item.type === "list-thread").length;
  return [
    ...unsent,
    ...pending,
    ...(blocked.length === 0
      ? []
      : [
          {
            type: "list-section",
            key: "list-section:needs-you",
            kind: "needs-you",
            count: blocked.length,
          } as const,
          ...blocked,
        ]),
    ...working,
    ...(rest.length === 0
      ? []
      : [
          {
            type: "list-section",
            key: "list-section:recent",
            kind: "recent",
            count: restCount,
          } as const,
          ...rest,
        ]),
    ...(parkedIndex < 0 ? [] : items.slice(parkedIndex)),
  ];
}
