import { memo, use } from "react";
import { type PendingApproval } from "../../session-logic";
import { ApprovalRequest } from "./ApprovalRequest";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { TimelineRowCtx } from "./timelineRowContext";

/** A pending approval as a card in the transcript, for a thread that shows no composer. */
export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
}: {
  approval: PendingApproval;
}) {
  const { respondingRequestIds, canOperateThread, onRespondToApproval } = use(TimelineRowCtx);
  return (
    <div
      data-v2-item-type="approval_request"
      className="my-1.5 min-w-0 rounded-xl border border-border/60 bg-card p-3"
    >
      <ApprovalRequest
        approval={approval}
        actions={
          onRespondToApproval ? (
            <ComposerPendingApprovalActions
              requestId={approval.requestId}
              disabled={!canOperateThread}
              isResponding={respondingRequestIds.includes(approval.requestId)}
              canRespond={approval.responseCapability === "live"}
              options={approval.options}
              onRespondToApproval={onRespondToApproval}
            />
          ) : null
        }
      />
    </div>
  );
});
