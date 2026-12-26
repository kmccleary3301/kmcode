import { useAtomValue } from "@effect/atom-react";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import * as DateTime from "effect/DateTime";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { Pressable } from "react-native";
import { StackActions, useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { useState } from "react";
import Animated from "react-native-reanimated";
import {
  FADE_IN,
  FADE_OUT,
  MotionSwap,
  SHORT_FADE_IN,
  useMobileMotion,
} from "../../components/ui/Motion";
import { AppText as Text } from "../../components/ui/AppText";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { environmentThreadDetails } from "../../state/threads";
import { subagentCardElapsed } from "./subagent-card-presentation";
import { SubagentProviderMark, useSubagentProvider } from "./SubagentRow";
import { SubagentStatusDot } from "./SubagentStatusDot";
import { resolveSubagentRowPresentation } from "./threadAgentsPresentation";
import { useVisibleElapsedClock } from "./use-visible-second-clock";
import { subagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { WorkLogBlock, WorkLogIconSlot, WorkLogPressable } from "./work-log-layout";

import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { useOpenLinkedThreadRead } from "./useOpenLinkedThread";

type SubagentItem = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;
function AgentMark({ environmentId, item }: { environmentId: EnvironmentId; item: SubagentItem }) {
  return <SubagentProviderMark provider={useSubagentProvider(environmentId, item)} size={16} />;
}

function AgentElapsed({ agent }: { agent: SubagentItem }) {
  const nowMs = useVisibleElapsedClock(
    isActiveSubagentStatus(agent.status) && agent.startedAt
      ? DateTime.toEpochMillis(agent.startedAt)
      : null,
  );
  const elapsed = subagentCardElapsed([agent], nowMs, useMessages(), useFormattingLocale());
  // It counts tenths. A fade is slower than that, so the digits would never come into focus.
  return elapsed ? (
    <Text numberOfLines={1} className="text-xs tabular-nums text-foreground-muted">
      {elapsed}
    </Text>
  ) : null;
}

export function ThreadSubagentGroup(props: {
  readonly entry: Extract<ThreadFeedEntry, { type: "activity-group" }>;
  readonly onToggle: (groupId: string, anchorKey: string) => void;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const openLinkedRead = useOpenLinkedThreadRead();
  const { agentToggle: toggle, activities } = props.entry;
  const members = activities.flatMap(({ projectedItem }) =>
    projectedItem.item.type === "subagent" ? [projectedItem.item] : [],
  );
  const liveAgents = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(props.environmentId, members[0]!.threadId)),
    (thread) => thread?.projection.subagents,
  );
  const agents = members.map((item) => {
    const live = liveAgents?.find((agent) => agent.id === item.subagentId);
    return {
      ...item,
      title: live?.title?.trim() || item.title,
      status: live?.status ?? item.status,
      startedAt: live?.startedAt ?? item.startedAt,
      completedAt: live?.completedAt ?? item.completedAt,
      result: live?.result ?? item.result,
      progress: live?.progress ?? item.progress,
    };
  });
  const [initialCount] = useState(agents.length);
  const [hadToggle] = useState(!!toggle);
  const { reduced } = useMobileMotion();
  const enter = reduced ? SHORT_FADE_IN : FADE_IN;
  const reach = useLinkedThreadReach(props.environmentId, agents);
  return (
    <WorkLogBlock continues={props.entry.continuesWorkLog}>
      {agents.map((agent, index) => {
        const presentation = resolveSubagentRowPresentation(agent, false, messages);
        // A task in a linked environment opens there, if this app is connected to it.
        const target = subagentThreadTarget(
          agent,
          props.environmentId,
          reach.ownConnection,
          reach.isLinked,
        );
        return (
          // A different agent can take over this slot when one finishes.
          // oxlint-disable-next-line react/no-array-index-key -- The slot stays in place as its name and clock crossfade.
          <Animated.View key={index} entering={index >= initialCount ? enter : undefined}>
            <WorkLogPressable
              accessible
              accessibilityRole={target === null ? undefined : "link"}
              accessibilityHint={
                target === null
                  ? gt`Provider-managed agent`
                  : target.linked === undefined
                    ? gt`Opens this agent's thread`
                    : gt`Opens a read-only view of this agent's thread on ${{ label: target.linked.label }}`
              }
              disabled={target === null}
              onPress={() => {
                if (target === null) return;
                if (target.linked !== undefined) {
                  openLinkedRead(target, target.linked, agent.title, {
                    source: {
                      environmentId: props.environmentId,
                      threadId: members[0]!.threadId,
                    },
                  });
                  return;
                }
                if (
                  openInspector(
                    { environmentId: props.environmentId, threadId: members[0]!.threadId },
                    {
                      type: "thread",
                      environmentId: target.environmentId,
                      threadId: target.threadId,
                    },
                  )
                )
                  return;
                navigation.dispatch(
                  StackActions.push("Thread", {
                    environmentId: String(target.environmentId),
                    threadId: String(target.threadId),
                  }),
                );
              }}
            >
              <WorkLogIconSlot>
                <AgentMark item={agent} environmentId={props.environmentId} />
              </WorkLogIconSlot>
              <MotionSwap value={presentation.title} style={{ minWidth: 0, flex: 1 }}>
                {(title) => (
                  <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">
                    {title}
                  </Text>
                )}
              </MotionSwap>
              <AgentElapsed agent={agent} />
              <MotionSwap value={presentation.statusLabel}>
                {(label) => (
                  <Text numberOfLines={1} className="text-xs text-foreground-muted">
                    {label}
                  </Text>
                )}
              </MotionSwap>
              <SubagentStatusDot tone={presentation.tone} />
            </WorkLogPressable>
          </Animated.View>
        );
      })}
      {toggle ? (
        <Animated.View entering={hadToggle ? undefined : enter} exiting={FADE_OUT}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: toggle.expanded }}
            accessibilityValue={{ text: toggle.summary }}
            onPress={() => props.onToggle(toggle.groupId, props.entry.id)}
            className="min-h-[44px] justify-center pl-8 active:opacity-70"
          >
            <Text className="text-sm text-foreground-muted">
              {toggle.expanded
                ? gt`Show less`
                : gt`${plural({ count: toggle.count }, { one: part`Show ${{ count: toggle.count }} more`, other: part`Show ${{ count: toggle.count }} more` })}`}
            </Text>
          </Pressable>
        </Animated.View>
      ) : null}
    </WorkLogBlock>
  );
}
