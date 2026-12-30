import { SymbolView } from "../../components/ui/AppSymbol";
import { useChildThreadInputs } from "../../state/entities";
import { useAtomValue } from "@effect/atom-react";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import * as DateTime from "effect/DateTime";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { createContext, useContext, useLayoutEffect, useState, type ComponentProps } from "react";
import { Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { StackActions, useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2TurnItem,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import Animated, {
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
  type LayoutAnimationFunction,
} from "react-native-reanimated";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING } from "../../lib/easing";
import { MINIMAL_WORK_ROW_HEIGHT } from "../../lib/layout";
import {
  RESULT_IN,
  FADE_IN,
  MotionSwap,
  SHORT_FADE_IN,
  STEP_SLIDE,
  useMobileMotion,
} from "../../components/ui/Motion";
import { AppText as Text } from "../../components/ui/AppText";
import {
  workEntryStep,
  type ThreadFeedActivity,
  type ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { environmentThreadDetails } from "../../state/threads";
import { subagentCardElapsed } from "./subagent-card-presentation";
import {
  AgentCaret,
  MinimalAgentRow,
  useMinimalTranscript,
  SubagentProviderMark,
  useSubagentProvider,
} from "./SubagentRow";
import { AgentGlyph, SubagentStatusDot } from "./SubagentStatusDot";
import {
  agentCounts,
  agentDestination,
  agentPreview,
  resolveSubagentRowPresentation,
} from "./threadAgentsPresentation";
import { useVisibleElapsedClock } from "./use-visible-second-clock";
import {
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "@t3tools/client-runtime/state/thread-subagents";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { InkPressable, RowPressable } from "../../components/ui/RowPressable";
import { TranscriptBody, WorkLogBlock, WorkLogIconSlot, WorkLogPressable } from "./work-log-layout";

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

/** The step that started these agents and how far it had faded in, for a group in its place. */
export const LaunchedFrom = createContext<{
  readonly step: ThreadFeedActivity;
  readonly level: number;
} | null>(null);

/** The heading is taller than a step, so its words set off from where the step had them. */
function useDownFromStep(from: boolean) {
  const y = useSharedValue(from ? (MINIMAL_WORK_ROW_HEIGHT - 44) / 2 : 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an entering animation would hide the heading until it is over
  useLayoutEffect(() => {
    y.set(withTiming(0, { duration: MOBILE_MOTION.enter, easing: MOBILE_EASING.move }));
  }, [y]);
  return useAnimatedStyle(() => ({ transform: [{ translateY: y.get() }] }));
}

type GroupProps = {
  readonly entry: Extract<ThreadFeedEntry, { type: "activity-group" }>;
  readonly expandedRows: Readonly<Record<string, boolean>>;
  readonly onToggleRow: (id: string, anchorKey: string) => void;
  readonly contentWidth: number;
  readonly onToggle: (groupId: string, anchorKey: string) => void;
  readonly environmentId: EnvironmentId;
};
export function ThreadSubagentGroup(props: GroupProps) {
  const minimal = useMinimalTranscript();
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const openLinkedRead = useOpenLinkedThreadRead();
  const { activities } = props.entry;
  const members = activities.flatMap(({ projectedItem }) =>
    projectedItem.item.type === "subagent" ? [projectedItem.item] : [],
  );
  const liveAgents = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(props.environmentId, members[0]!.threadId)),
    (thread) => thread?.projection.subagents,
  );
  const navigate = (target: SubagentThreadTarget, title: string | null) => {
    if (target.linked !== undefined) {
      openLinkedRead(target, target.linked, title, {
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
  };
  if (minimal)
    return <Launch key={props.entry.id} {...props} liveAgents={liveAgents} navigate={navigate} />;
  return <ClassicAgents {...props} members={members} liveAgents={liveAgents} navigate={navigate} />;
}

type ResolvedGroupProps = GroupProps & {
  readonly navigate: (target: SubagentThreadTarget, title: string | null) => void;
  readonly liveAgents: readonly OrchestrationV2Subagent[] | undefined;
};
function ClassicAgents(props: ResolvedGroupProps & { members: SubagentItem[] }) {
  const {
    members,
    liveAgents,
    navigate,
    entry: { agentToggle: toggle },
  } = props;
  const gt = useGT();
  const messages = useMessages();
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
                  navigate(target, agent.title);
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

function Launch({
  entry,
  liveAgents,
  navigate,
  environmentId,
  onToggle,
  expandedRows,
  onToggleRow,
  contentWidth,
}: ResolvedGroupProps) {
  const gt = useGT();
  const messages = useMessages();
  const { fontScale } = useWindowDimensions();
  const { agentToggle: toggle } = entry;
  const expanded = expandedRows;
  const toggleRow = (id: string) => onToggleRow(id, entry.id);
  const seen = new Set<string>();
  const latest = new Map(liveAgents?.map((agent) => [agent.id, agent]));
  const rows = (entry.agentLaunch ?? entry.activities).flatMap((activity) => {
    const item = activity.projectedItem.item;
    if (item.type !== "subagent" || seen.has(item.subagentId)) return [];
    seen.add(item.subagentId);
    const live = latest.get(item.subagentId);
    // Keep the launch identity and restore only bodies that were omitted in the fresher record.
    const agent = {
      ...item,
      model: null,
      ...live,
      title: live?.title?.trim() || item.title,
      prompt: live?.prompt || item.prompt,
      result: live && !live.resultOmitted ? live.result : live?.result || item.result,
      progress: live ? live.progress : item.progress,
    };
    return [{ activity, agent }];
  });
  const first = rows[0]!.agent;
  const reach = useLinkedThreadReach(
    environmentId,
    rows.map((r) => r.agent),
  );
  const requests = useChildThreadInputs(scopeThreadRef(environmentId, first.threadId));
  const members = rows.map((row) => ({
    ...row,
    ...agentDestination(row.agent, environmentId, reach, requests),
  }));
  const counts = agentCounts(
    members.map((member) => member.state),
    messages,
  );
  const mixed = members.some(
    ({ agent }) =>
      agent.providerInstanceId !== first.providerInstanceId ||
      agent.remoteChild?.environmentId !== first.remoteChild?.environmentId,
  );
  const live =
    counts.working + counts.pending + counts.waiting + counts.approval + counts.input > 0;
  const groupKey = `agent-collapse:${entry.id}`;
  const open = expanded[groupKey] !== true;
  const count = members.length;
  const label = gt`${plural({ count }, { one: part`${{ count }} agent`, other: part`${{ count }} agents` })}`;
  const verb = live ? gt`Delegating to` : gt`Delegated to`;
  const { visible, remaining: hidden } = agentPreview(members, entry.agentPreviewIds);
  const remaining = entry.agentPreviewIds ? hidden : (toggle?.count ?? 0);
  const more = entry.agentPreviewExpanded ?? toggle?.expanded;
  const wide = contentWidth >= 350;
  const alert = counts.alerts;
  const { reduced } = useMobileMotion();
  const launch = useContext(LaunchedFrom);
  const [step] = useState(() => launch && workEntryStep(launch.step.workEntry, messages));
  const down = useDownFromStep(!!step && !reduced);
  const ids = members.map(({ agent }) => agent.subagentId);
  const known = ids.join();
  const [roster, setRoster] = useState({ known, ids, fresh: launch ? ids : [] });
  if (roster.known !== known)
    setRoster({ known, ids, fresh: ids.filter((id) => !roster.ids.includes(id)) });
  // The card brings its first agent. Any that join it open their own place, one after the other.
  const arrives = (id: (typeof ids)[number]) => {
    const place = roster.fresh.indexOf(id);
    return place < 0 || (place === 0 && roster.fresh.length === ids.length) ? undefined : place;
  };
  const glyph = open ? "group" : counts.working ? "working" : "agents";
  return (
    <View className="pb-1.5">
      <Animated.View style={down}>
        <InkPressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={[verb, label, counts.accessibilityLabel].filter(Boolean).join(", ")}
          onPress={() => toggleRow(groupKey)}
          contentClassName="min-h-[44px] flex-row items-center gap-2"
        >
          <MotionSwap
            icon
            value={glyph}
            from={step && !reduced ? "launch" : undefined}
            fromLevel={launch?.level}
            className="size-[16px] items-center justify-center"
            aria-hidden
          >
            {(shown) =>
              shown === "launch" ? (
                <SymbolView
                  name="agent.working"
                  size={16}
                  tintColorClassName="accent-primary-text"
                />
              ) : shown === "group" ? (
                <SymbolView name="person.2" size={16} tintColorClassName="accent-icon-muted" />
              ) : shown === "working" ? (
                <AgentGlyph state="working" />
              ) : (
                <SymbolView name="robot" size={15} tintColorClassName="accent-icon-muted" />
              )
            }
          </MotionSwap>
          <View className="min-w-0 shrink flex-row items-center gap-1.5">
            <View className="min-w-0 shrink flex-row flex-wrap items-center gap-x-1.5">
              <MotionSwap
                blend={live}
                value={verb}
                from={step && !reduced ? "launch" : undefined}
                fromLevel={launch?.level}
              >
                {(words) =>
                  words === "launch" ? (
                    <Text className="text-sm text-foreground">{step?.verb}</Text>
                  ) : (
                    <Text className="text-sm text-step">{words}</Text>
                  )
                }
              </MotionSwap>
              <Animated.View layout={reduced ? undefined : STEP_SLIDE}>
                <MotionSwap
                  loose
                  value="agents"
                  from={step && !reduced ? "launch" : undefined}
                  fromLevel={launch?.level}
                >
                  {(shown) =>
                    shown === "launch" ? (
                      <Text numberOfLines={1} className="text-sm text-step-detail">
                        {step?.object}
                      </Text>
                    ) : (
                      <View className="flex-row items-center gap-1.5">
                        {!mixed ? (
                          <SubagentProviderMarkWithLookup
                            agent={first}
                            environmentId={environmentId}
                          />
                        ) : null}
                        <MotionSwap blend value={label}>
                          {(words) => <Text className="text-sm text-step-detail">{words}</Text>}
                        </MotionSwap>
                      </View>
                    )
                  }
                </MotionSwap>
              </Animated.View>
              {alert ? (
                <Animated.View
                  entering={reduced ? undefined : RESULT_IN}
                  layout={reduced ? undefined : STEP_SLIDE}
                >
                  <Text
                    className={
                      counts.failed
                        ? "text-xs text-danger-foreground"
                        : "text-xs text-warning-foreground"
                    }
                  >
                    {alert}
                  </Text>
                </Animated.View>
              ) : null}
            </View>
            <Animated.View layout={reduced ? undefined : STEP_SLIDE}>
              <AgentCaret open={open} side />
            </Animated.View>
          </View>
        </InkPressable>
      </Animated.View>
      <TranscriptBody open={open} arrives={launch ? 0 : undefined}>
        <View
          className="overflow-hidden rounded-[12px] border border-raised-border"
          style={{ marginStart: wide && fontScale < 1.3 ? 18 : 0 }}
        >
          {members.map(({ agent, activity, state, offline, target }, index) => {
            const key = `agent-detail:${agent.subagentId}`;
            const shown = more || visible[index];
            return (
              <TranscriptBody
                key={agent.subagentId}
                open={!!shown}
                arrives={arrives(agent.subagentId)}
              >
                <View
                  className="border-border-subtle"
                  style={{ borderTopWidth: index ? StyleSheet.hairlineWidth : 0 }}
                >
                  <MinimalAgentRow
                    agent={agent}
                    source={activity.projectedItem}
                    mixed={mixed}
                    state={state}
                    offline={offline}
                    open={!!expanded[key]}
                    environmentId={environmentId}
                    onToggle={() => toggleRow(key)}
                    onOpen={target ? () => navigate(target, agent.title) : undefined}
                    hint={
                      target?.linked
                        ? gt`Opens a read-only view of this agent's thread on ${{ label: target.linked.label }}`
                        : gt`Opens this agent's thread`
                    }
                  />
                </View>
              </TranscriptBody>
            );
          })}
          {toggle && remaining > 0 ? (
            <RowPressable
              accessibilityRole="button"
              accessibilityState={{ expanded: toggle.expanded }}
              accessibilityValue={{ text: counts.accessibilityLabel }}
              onPress={() => onToggle(toggle.groupId, entry.id)}
              interactionClassName="bg-foreground/5"
              className="min-h-[44px] flex-row items-center gap-1.5 border-border-subtle"
              style={{ paddingStart: mixed ? 55 : 35, borderTopWidth: StyleSheet.hairlineWidth }}
            >
              <Text className="shrink text-xs text-foreground-secondary">
                {toggle.expanded
                  ? gt`Show less`
                  : gt`${plural({ count: remaining }, { one: part`Show ${{ count: remaining }} more`, other: part`Show ${{ count: remaining }} more` })}`}
              </Text>
              <AgentCaret open={toggle.expanded} />
            </RowPressable>
          ) : null}
        </View>
      </TranscriptBody>
    </View>
  );
}

function SubagentProviderMarkWithLookup({
  agent,
  environmentId,
}: Pick<ComponentProps<typeof MinimalAgentRow>, "agent" | "environmentId">) {
  return <SubagentProviderMark provider={useSubagentProvider(environmentId, agent)} size={16} />;
}
