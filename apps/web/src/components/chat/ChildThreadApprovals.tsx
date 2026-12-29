import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { ApprovalRequest } from "./ApprovalRequest";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";

const approvalKey = (entry: ChildThreadApproval) =>
  JSON.stringify([entry.thread.environmentId, entry.thread.threadId, entry.approval.requestId]);

/**
 * What this thread's agents wait on, docked on the composer like the thread's own approvals.
 * One at a time: a stack of them would push the transcript off the screen.
 */
export function ChildThreadApprovals({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const index = Math.max(
    0,
    approvals.findIndex((entry) => approvalKey(entry) === pickedKey),
  );
  const entry = approvals[index];
  if (!entry) return null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="spacious">
        <ChildApproval
          entry={entry}
          index={index}
          count={approvals.length}
          onNext={() => setPickedKey(approvalKey(approvals[(index + 1) % approvals.length]!))}
        />
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

function ChildApproval({
  entry,
  index,
  count,
  onNext,
}: {
  entry: ChildThreadApproval;
  index: number;
  count: number;
  onNext: () => void;
}) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const gt = useGT();
  const [respondingKey, setRespondingKey] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const { approval } = entry;
  const key = approvalKey(entry);
  const responding = respondingKey !== null;
  return (
    <ApprovalRequest
      approval={approval}
      from={entry.title}
      position={
        count > 1 ? (
          <InlineButton tone="muted" onClick={onNext} aria-label={gt`Next approval`}>
            {index + 1}/{count}
            <ChevronRightIcon aria-hidden className="size-3" />
          </InlineButton>
        ) : null
      }
      error={failed?.key === key ? failed.message : null}
      actions={
        <ComposerPendingApprovalActions
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={approval.responseCapability === "live"}
          disabled={!canRespond}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canRespond || responding) return;
            setRespondingKey(key);
            setFailed(null);
            const result = await respond({
              environmentId: entry.thread.environmentId,
              input: { threadId: entry.thread.threadId, requestId, decision },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setFailed({
                key,
                message:
                  failure instanceof Error
                    ? failure.message
                    : gt`Failed to submit approval decision.`,
              });
            }
            setRespondingKey(null);
            return result;
          }}
        />
      }
    />
  );
}
