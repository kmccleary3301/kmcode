import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { repositoryFilePath, turnChanges } from "@t3tools/client-runtime/state/thread-repositories";
import {
  nativeTodoPlanTasks,
  type NativeTodoPlan,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT } from "gt-react-native";
import { useRef } from "react";
import { View, type ViewInstance } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { environmentThreadDetails } from "../../state/threads";
import { DiffCounts } from "./thread-file-change-diff";
import { TodoDetails, useTodoProgress } from "./ThreadTodoPanel";
import { InkPressable } from "../../components/ui/RowPressable";
import { TranscriptBody, TranscriptCaret } from "./work-log-layout";

export function ThreadTurnRecap(props: {
  owner: ScopedThreadRef;
  messageId: MessageId;
  runId: RunId;
  plan: NativeTodoPlan | undefined;
  open: boolean;
  onToggle: (opener: ViewInstance | null) => void;
  onReview: (summary: ThreadCheckpointSummary) => void;
}) {
  const opener = useRef<ViewInstance>(null);
  const gt = useGT();
  const navigation = useNavigation();
  const checkpoints = useAtomValue(environmentThreadDetails.checkpointSummariesAtom(props.owner));
  const checkpoint = checkpoints.findLast(
    (c) =>
      c.runId === props.runId &&
      c.assistantMessageId === props.messageId &&
      (c.status === "ready" || c.repositories?.length),
  );
  const tasks = props.plan ? nativeTodoPlanTasks(props.plan) : [];
  const { label } = useTodoProgress(tasks);
  const changes = checkpoint ? turnChanges(checkpoint) : null;
  const byPath = new Map<string, ThreadCheckpointSummary["files"][number]>();
  for (const file of changes?.rootFiles ?? []) byPath.set(file.path, file);
  for (const repo of changes?.repositories ?? []) {
    for (const file of repo.files) {
      const path = repositoryFilePath(repo.relativePath ?? repo.repositoryPath, file.path);
      byPath.set(path, { ...file, path });
    }
  }
  const files = Array.from(byPath.values());
  const totals =
    checkpoint?.filesTotal || checkpoint?.repositories?.some((r) => r.filesTotal)
      ? changes?.totals
      : turnChanges({ files }).totals;
  const count = totals?.count ?? 0;
  if (!count && !tasks.length) return null;
  function review(path?: string) {
    if (!checkpoint) return;
    props.onReview(checkpoint);
    navigation.navigate("ThreadReview", {
      ...props.owner,
      turnCount: checkpoint.checkpointTurnCount,
      ...(path ? { path } : {}),
    });
  }
  return (
    <View ref={opener} collapsable={false} className="mt-[8px]">
      <InkPressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.open }}
        onPress={() => props.onToggle(opener.current)}
        contentClassName="min-h-[44px] flex-row flex-wrap items-center gap-1.5"
      >
        {tasks.length ? <Text className="text-[13px] text-foreground-muted">{label}</Text> : null}
        {tasks.length && count ? <Text className="text-foreground-muted">·</Text> : null}
        {count ? (
          <Text className="text-[13px] text-foreground-muted">{gt`${plural({ count }, { one: part`${{ count }} file changed`, other: part`${{ count }} files changed` })}`}</Text>
        ) : null}
        <DiffCounts additions={totals?.additions} deletions={totals?.deletions} />
        <TranscriptCaret expanded={props.open} right />
      </InkPressable>
      <TranscriptBody open={props.open}>
        <View className="rounded-[12px] border border-border px-[12px] py-1">
          {props.plan && tasks.length ? (
            <View className="py-2">
              <TodoDetails plan={props.plan} live={false} />
            </View>
          ) : null}
          {tasks.length && count ? <View className="border-t-hairline border-border" /> : null}
          {files.map((file) => {
            const parts = file.path.split(/[\\/]/);
            const name = parts.pop();
            return (
              <InkPressable
                key={file.path}
                accessibilityRole="link"
                onPress={() => review(file.path)}
                contentClassName="min-h-[44px] flex-row items-center gap-2"
              >
                <SymbolView
                  name="doc.text"
                  size={14}
                  tintColorClassName="accent-foreground-muted"
                />
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-medium text-sm">{name}</Text>
                  {parts.length ? (
                    <Text className="text-xs text-foreground-muted">{parts.join("/")}</Text>
                  ) : null}
                </View>
                <DiffCounts additions={file.additions} deletions={file.deletions} />
              </InkPressable>
            );
          })}
          {count > files.length ? (
            <InkPressable
              accessibilityRole="link"
              onPress={() => review()}
              contentClassName="min-h-[44px] justify-center"
            >
              <Text className="text-sm">{gt`View all changes`}</Text>
            </InkPressable>
          ) : null}
        </View>
      </TranscriptBody>
    </View>
  );
}
