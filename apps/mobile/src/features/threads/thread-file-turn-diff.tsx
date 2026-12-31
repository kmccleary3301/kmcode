import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { deriveThreadCheckpointSummaries } from "@t3tools/client-runtime/state/thread-checkpoints";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { T, useGT } from "gt-react-native";
import { useMemo } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useCheckpointDiff } from "../../state/queries";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { getReadyReviewCheckpoints } from "../review/reviewModel";
import { ThreadFileChangeDiff } from "./thread-file-change-diff";
import { turnPatchForFile } from "./thread-file-change-diff-model";
import { reviewTurnDiffText } from "@t3tools/client-runtime/state/thread-repositories";

const NO_CHECKPOINTS: ReadonlyArray<ThreadCheckpointSummary> = [];

export function FileChangeNote(props: { readonly children: string }) {
  return <Text className="py-0.5 text-sm text-foreground-muted">{props.children}</Text>;
}

/**
 * An edit whose provider named the file and nothing else. Once the turn is over its checkpoint
 * still knows what changed in that file, so that is what opens.
 */
export function ThreadFileTurnDiff(props: {
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>;
  readonly threadRef: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const { item, threadRef } = props;
  const structure = useQuietThreadStructure(threadRef);
  const projection = structure?.projection;
  const checkpoints = useMemo(
    () =>
      projection === undefined
        ? NO_CHECKPOINTS
        : getReadyReviewCheckpoints(deriveThreadCheckpointSummaries(projection)),
    [projection],
  );
  const turnCount = checkpoints.find(
    (checkpoint) => checkpoint.runId === item.runId,
  )?.checkpointTurnCount;
  const turnDiff = useCheckpointDiff({
    environmentId: turnCount === undefined ? null : (threadRef?.environmentId ?? null),
    threadId: turnCount === undefined ? null : (threadRef?.threadId ?? null),
    fromTurnCount: turnCount === undefined ? null : Math.max(0, turnCount - 1),
    toTurnCount: turnCount ?? null,
    ignoreWhitespace: false,
  });
  const diff = turnDiff.data;
  const change = useMemo(() => {
    const patch = diff === null ? null : turnPatchForFile(reviewTurnDiffText(diff), item.fileName);
    return patch === null ? null : { ...item, diffStr: patch };
  }, [diff, item]);

  if (change !== null) {
    return (
      <View className="gap-1.5">
        <Text className="text-xs text-foreground-muted">
          <T>All changes to this file in this turn</T>
        </Text>
        <ThreadFileChangeDiff item={change} />
      </View>
    );
  }
  if (turnCount !== undefined && diff === null && turnDiff.error === null) {
    return <FileChangeNote>{gt`Loading changes…`}</FileChangeNote>;
  }
  return <FileChangeNote>{gt`This edit came without its changes.`}</FileChangeNote>;
}
