import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { ScrollView, View } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";
import { FADE_IN, PANEL_EXITING } from "../../components/ui/Motion";
import { AppText } from "../../components/ui/AppText";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { PendingApprovalCard } from "./PendingApprovalCard";

function ChildApproval({
  entry,
  index,
  total,
  onNext,
  maxHeight,
}: {
  readonly entry: ChildThreadApproval;
  readonly index: number;
  readonly total: number;
  readonly onNext: () => void;
  readonly maxHeight: DerivedValue<number>;
}) {
  const gt = useGT();
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <View className="mx-3.5 my-2 gap-2">
      <PendingApprovalCard
        environmentId={entry.thread.environmentId}
        threadId={entry.thread.threadId}
        from={entry.title}
        approvalPosition={{ index, total }}
        onNext={onNext}
        canOperateThread={canRespond}
        approval={entry.approval}
        maxHeight={maxHeight}
        respondingApprovalId={responding ? entry.approval.requestId : null}
        onRespond={async (requestId, decision) => {
          if (!canRespond || responding) return;
          setResponding(true);
          setError(null);
          const result = await respond({
            environmentId: entry.thread.environmentId,
            input: { threadId: entry.thread.threadId, requestId, decision },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const failure = squashAtomCommandFailure(result);
            setError(
              failure instanceof Error ? failure.message : gt`Failed to submit approval decision.`,
            );
          }
          setResponding(false);
          return result;
        }}
      />
      {error !== null ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

const approvalKey = (entry: ChildThreadApproval) =>
  JSON.stringify([entry.thread.environmentId, entry.thread.threadId, entry.approval.requestId]);

/** What this thread's agents wait on, one at a time so the answers stay on screen. */
export function ChildThreadApprovals({
  threadRef,
  maxHeight,
}: {
  threadRef: ScopedThreadRef | null;
  maxHeight: DerivedValue<number>;
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: maxHeight.value }));
  const index = Math.max(
    0,
    approvals.findIndex((entry) => approvalKey(entry) === pickedKey),
  );
  const entry = approvals[index];
  if (!entry) return null;
  return (
    <Animated.View
      entering={FADE_IN}
      exiting={PANEL_EXITING}
      style={heightStyle}
      className="overflow-hidden"
    >
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        <ChildApproval
          key={approvalKey(entry)}
          entry={entry}
          maxHeight={maxHeight}
          index={index}
          total={approvals.length}
          onNext={() => setPickedKey(approvalKey(approvals[(index + 1) % approvals.length]!))}
        />
      </ScrollView>
    </Animated.View>
  );
}
