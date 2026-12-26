import { useAtomValue } from "@effect/atom-react";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import * as DateTime from "effect/DateTime";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { StackActions, useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import Animated, {
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
  withDelay,
  withTiming,
  type LayoutAnimationFunction,
} from "react-native-reanimated";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING } from "../../lib/easing";
import { FADE_IN, MotionSwap, SHORT_FADE_IN, useMobileMotion } from "../../components/ui/Motion";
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

// The group shows a changing subset in launch order. The rows set off as the disclosure
// fades and reach its place once it is gone, then the newly visible agent fades in.
const MAKE_ROOM = MOBILE_MOTION.press / 2;
const LEAVE_GROUP = FadeOut.duration(MOBILE_MOTION.press).easing(MOBILE_EASING.arrive);
const JOIN_GROUP = FadeIn.duration(MOBILE_MOTION.swap)
  .delay(MAKE_ROOM + MOBILE_MOTION.adjust)
  .easing(MOBILE_EASING.arrive);
// The slot it takes over only has to clear. No row has to travel out of it first.
const REPLACE_AGENT = FadeIn.duration(MOBILE_MOTION.swap)
  .delay(MAKE_ROOM)
  .easing(MOBILE_EASING.arrive);
const MOVE_AGENT: LayoutAnimationFunction = (values) => {
  "worklet";
  const offset = values.currentOriginY - values.targetOriginY;
  return {
    initialValues: { transform: [{ translateY: offset }] },
    animations: {
      transform: [
        {
          translateY: withDelay(
            MAKE_ROOM,
            withTiming(0, {
              duration: MOBILE_MOTION.swap,
              easing: MOBILE_EASING.move,
            }),
          ),
        },
      ],
    },
  };
};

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
  const { reduced } = useMobileMotion();
  const ids = agents.map((agent) => agent.subagentId);
  const [order, setOrder] = useState({ ids, before: ids });
  if (order.ids.join() !== ids.join()) setOrder({ ids, before: order.ids });
  const reach = useLinkedThreadReach(props.environmentId, agents);
  return (
    <WorkLogBlock continues={props.entry.continuesWorkLog}>
      <LayoutAnimationConfig skipEntering>
        {agents.map((agent, index) => {
          const before = order.before[index];
          const replaces = before !== undefined && !ids.includes(before);
          const presentation = resolveSubagentRowPresentation(agent, false, messages);
          // A task in a linked environment opens there, if this app is connected to it.
          const target = subagentThreadTarget(
            agent,
            props.environmentId,
            reach.ownConnection,
            reach.isLinked,
          );
          return (
            <Animated.View
              key={agent.subagentId}
              layout={reduced ? undefined : MOVE_AGENT}
              entering={reduced ? SHORT_FADE_IN : replaces ? REPLACE_AGENT : JOIN_GROUP}
              exiting={reduced ? undefined : LEAVE_GROUP}
            >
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
                <MotionSwap value={presentation.statusLabel} end>
                  {(label) => (
                    <View className="flex-row items-center gap-1.5">
                      <AgentElapsed agent={agent} />
                      <Text numberOfLines={1} className="text-xs text-foreground-muted">
                        {label}
                      </Text>
                    </View>
                  )}
                </MotionSwap>
                <SubagentStatusDot tone={presentation.tone} />
              </WorkLogPressable>
            </Animated.View>
          );
        })}
        {toggle ? (
          <Animated.View
            key="disclosure"
            entering={reduced ? SHORT_FADE_IN : FADE_IN}
            exiting={reduced ? undefined : LEAVE_GROUP}
            layout={reduced ? undefined : MOVE_AGENT}
          >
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
      </LayoutAnimationConfig>
    </WorkLogBlock>
  );
}
