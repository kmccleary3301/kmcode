import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2TurnItemStatus } from "@t3tools/contracts/orchestrationV2";
import type { PendingApproval } from "@t3tools/client-runtime/work-log/thread-feed";
import { useEffect, useState } from "react";

import { useTurnItemDetail } from "../../state/queries";
import { useQuietVisibleTurnItems } from "../../state/use-thread-detail";
import { hasThreadFileChangeContent } from "./thread-file-change-diff-model";

const FINISHED_ITEM_STATUSES: ReadonlySet<OrchestrationV2TurnItemStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

/** The edit an approval asks about, with its text once the server has sent it. */
export function useApprovalFileChange(
  threadRef: ScopedThreadRef | null,
  approval: PendingApproval | null,
) {
  const isEdit = approval?.requestKind === "file-change";
  const visibleItems = useQuietVisibleTurnItems(isEdit ? threadRef : null);
  const path = isEdit ? (approval.detail?.trim() ?? "") : "";
  // An edit already made to the same file is a different change from the one being asked about.
  const matching =
    path === ""
      ? []
      : visibleItems.flatMap((row) =>
          row.item.type === "file_change" &&
          !FINISHED_ITEM_STATUSES.has(row.item.status) &&
          (row.item.fileName === path ||
            path.endsWith(`/${row.item.fileName}`) ||
            path.split(/[\\/]/u).at(-1) === row.item.fileName)
            ? [{ row, item: row.item }]
            : [],
        );
  const match = matching.length === 1 ? matching[0] : undefined;
  // The server sends an edit's text only when asked for it.
  const fetched = useTurnItemDetail(
    threadRef !== null && match !== undefined && !hasThreadFileChangeContent(match.item)
      ? { environmentId: threadRef.environmentId, row: { ...match.row, item: match.item } }
      : null,
  );
  const fetchedItem = fetched.data?.item;
  return {
    item: fetchedItem?.type === "file_change" ? fetchedItem : match?.item,
    isPending: fetched.isPending,
  };
}

const DETAILS_WAIT_LIMIT_MS = 700;

/**
 * Holds an approval back until what it asks about has loaded, so its card arrives at full height
 * instead of growing after it lands. A card that follows another one shows at once.
 */
export function useApprovalWithDetails(
  threadRef: ScopedThreadRef,
  approval: PendingApproval | null,
): PendingApproval | null {
  const [shown, setShown] = useState(false);
  const change = useApprovalFileChange(threadRef, approval);
  // The request arrives a moment before its text, and before the edit it asks about.
  const loading =
    approval !== null &&
    ((approval.detail === undefined && approval.title === undefined) ||
      (approval.requestKind === "file-change" && (change.isPending || change.item === undefined)));
  const waiting = loading && !shown;
  const visible = approval !== null && !waiting;
  if (shown !== visible) setShown(visible);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The delayed reveal keeps an arriving approval card at full height.
  useEffect(() => {
    if (!waiting) return;
    const limit = setTimeout(() => setShown(true), DETAILS_WAIT_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [waiting]);
  return visible ? approval : null;
}
