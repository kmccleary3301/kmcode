import { useAtomValue } from "@effect/atom-react";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import type { NodeId, ScopedThreadRef } from "@t3tools/contracts";
import { use } from "react";

import { useTurnItemDetail } from "../../state/queries";
import { environmentThreadDetails } from "../../state/threads";
import { useOpensWhole } from "./ActivityDisclosure";
import { TimelineRowCtx } from "./timelineRowContext";

/**
 * An agent's answer for a panel that opens to it. A thread carries only the first line or so of a
 * long one, so the rest is read when the panel is asked for; `opens` says when to show it.
 */
export function useSubagentAnswer(input: {
  readonly parentRef: ScopedThreadRef;
  readonly subagentId: NodeId;
  readonly preview: string | undefined;
  readonly open: boolean;
}) {
  const source = use(TimelineRowCtx)?.turnItemSource?.detail;
  const cut = useAtomValue(environmentThreadDetails.threadAtom(input.parentRef), (thread) =>
    input.open
      ? (thread?.projection.visibleTurnItems.findLast(
          ({ item }) =>
            item.type === "subagent" &&
            item.subagentId === input.subagentId &&
            item.resultOmitted === true,
        ) ?? null)
      : null,
  );
  const detail = useTurnItemDetail(
    cut === null
      ? null
      : {
          environmentId: input.parentRef.environmentId,
          threadId: cut.sourceThreadId,
          itemId: cut.sourceItemId,
          revision: turnItemDetailRevision(cut.item),
        },
    source,
  );
  const whole = detail.data?.item;
  return {
    answer:
      (whole?.type === "subagent" ? whole.result?.trim() || undefined : undefined) ?? input.preview,
    opens: useOpensWhole(input.open, cut !== null && detail.isPending && !detail.data),
  };
}
