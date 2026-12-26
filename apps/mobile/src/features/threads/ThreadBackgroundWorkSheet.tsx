import { useMinimalTranscript } from "./SubagentRow";
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { subagentCardDetail } from "@t3tools/client-runtime/state/subagent-display";
import { presentPendingBackgroundWork } from "@t3tools/client-runtime/state/thread-execution";
import {
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "@t3tools/client-runtime/state/thread-subagents";
import { pullRequestAuthorPriority } from "@t3tools/client-runtime/thread-pull-requests";
import {
  backgroundStatusLabel,
  outputTail,
} from "@t3tools/client-runtime/work-log/background-work";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import {
  isPullRequestWatchTask,
  pullRequestWatchTaskId,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages, plural, part } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { Button } from "../../components/ui/Button";
import { FADE_IN, FADE_OUT } from "../../components/ui/Motion";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { cn } from "../../lib/cn";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useChildThreadInputs } from "../../state/entities";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useReconciledThreadPullRequests } from "../../state/pull-request-observations";
import {
  threadEnvironment,
  environmentThreadDetails,
  environmentThreadShells,
} from "../../state/threads";
import { PullRequestDiffStats } from "../pull-requests/PullRequestPresentation";
import { pullRequestListReviewStatus } from "../pull-requests/pullRequestList";
import {
  pullRequestChecksStatus,
  pullRequestConflict,
  pullRequestStatus,
} from "../pull-requests/pullRequestStatus";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useSubagentElapsed } from "./ThreadAgentsSheet";
import {
  resolveSubagentRowPresentation,
  agentDestination,
  agentStateLabel,
  type MinimalAgentState,
  type SubagentRowPresentation,
} from "./threadAgentsPresentation";
import { AgentGlyph, SubagentStatusDot } from "./SubagentStatusDot";
import { useSubagentStop } from "./useSubagentStop";
import { ThreadCommandOutput, useCommandOutputStreaming } from "./thread-command-output";
import { CommandCodeText } from "./thread-work-log";
import { useOpenLinkedThreadRead } from "./useOpenLinkedThread";

function AgentElapsed({ subagent }: { subagent: Parameters<typeof useSubagentElapsed>[0] }) {
  const elapsed = useSubagentElapsed(subagent, true);
  return elapsed ? (
    <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{elapsed}</Text>
  ) : null;
}

type BackgroundWorkTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

export function ThreadBackgroundWorkSheet({ route }: StaticScreenProps<BackgroundWorkTarget>) {
  const navigation = useNavigation();
  const openLinkedRead = useOpenLinkedThreadRead();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const minimal = useMinimalTranscript();
  const target = route.params;
  const threadRef = scopeThreadRef(target.environmentId, target.threadId);
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(threadRef));
  const detail = useAtomValue(environmentThreadDetails.threadAtom(threadRef));
  const pendingTasks = thread?.pendingBackgroundTasks ?? [];
  const turnItems = detail?.projection.turnItems ?? [];
  const presentation = presentPendingBackgroundWork(pendingTasks, m);
  const requests = useChildThreadInputs(threadRef);
  const streams = useCommandOutputStreaming(target.environmentId);
  const { themeAppearance } = useAppearancePreferences();
  const openPr = useOpenPullRequest({ replace: true, context: thread ?? undefined });
  const links = useReconciledThreadPullRequests(target.environmentId, thread?.pullRequests ?? []);
  const [expanded, setExpanded] = useState(true);
  const byTask = new Map(pendingTasks.map((task) => [task.taskId, task]));
  const byWatch = new Map(links.map((link) => [pullRequestWatchTaskId(link), link]));
  const items = presentation?.items ?? [];
  const watches = items
    .filter(isPullRequestWatchTask)
    .map((item) => {
      const link = byWatch.get(item.taskId);
      return {
        item,
        link,
        priority: link?.snapshot ? pullRequestAuthorPriority(link.snapshot) : Infinity,
      };
    })
    .sort((a, b) => a.priority - b.priority);
  const count = watches.length;
  const showRepository = new Set(watches.map(({ link }) => link?.repository)).size > 1;
  const watchRows = watches.map(({ link, item }) =>
    link ? (
      <WatchRow key={item.taskId} link={link} showRepository={showRepository} onOpen={openPr} />
    ) : (
      <Text key={item.taskId} className="py-2 text-sm">
        {item.label}
      </Text>
    ),
  );
  const rows = items
    .filter((item) => !isPullRequestWatchTask(item))
    .map((item) => {
      const pending = byTask.get(item.taskId);
      const itemKey = pending?.nativeItemId ?? item.taskId;
      const turnItem = turnItems.findLast((candidate) =>
        pending?.itemId === undefined
          ? candidate.id === itemKey ||
            candidate.nativeItemRef?.nativeId === itemKey ||
            (candidate.type === "subagent" && candidate.subagentId === item.taskId)
          : candidate.id === pending.itemId,
      );
      const agent = turnItem?.type === "subagent" ? turnItem : undefined;
      const childThreadId = item.childThreadId ?? agent?.childThreadId ?? null;
      const remoteChild = agent?.remoteChild;
      const request = requests.find(
        (child) =>
          child.environmentId === (remoteChild?.environmentId ?? target.environmentId) &&
          child.id === (remoteChild?.threadId ?? childThreadId),
      );
      return { item, pending, turnItem, agent, childThreadId, remoteChild, request };
    });
  const agents = rows
    .filter((row) => row.item.kind === "subagent")
    .sort((a, b) => Number(!!b.request) - Number(!!a.request));
  const work = rows.filter((row) => row.item.kind !== "subagent");
  const reach = useLinkedThreadReach(target.environmentId, agents);
  const openThread = (child: SubagentThreadTarget, title: string) => {
    void Haptics.selectionAsync();
    if (child.linked !== undefined) {
      openLinkedRead(child, child.linked, title, { source: target, replace: true });
      return;
    }
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: child.environmentId,
        threadId: child.threadId,
      }),
    );
  };
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Background work`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="px-4 pt-2"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {presentation === null ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">
              <T>Nothing running in the background.</T>
            </Text>
          ) : null}
          {agents.length > 0 ? (
            <View className={minimal ? "mb-2 overflow-hidden rounded-[14px] bg-raised" : "pb-2"}>
              <Text
                accessibilityRole="header"
                className={
                  minimal
                    ? "min-h-[44px] px-3 py-3 font-t3-medium text-sm"
                    : "py-1.5 font-t3-medium text-sm"
                }
              >{gt`Subagents`}</Text>
              {agents.map((row) => {
                const { agent, request, item } = row;
                const liveAgent = detail?.projection.subagents.find(
                  (candidate) => candidate.id === agent?.subagentId,
                );
                const source = minimal ? (liveAgent ?? agent) : agent;
                const destination =
                  minimal && source
                    ? agentDestination(source, target.environmentId, reach, requests)
                    : null;
                const child = destination
                  ? destination.target
                  : subagentThreadTarget(
                      row,
                      target.environmentId,
                      reach.ownConnection,
                      reach.isLinked,
                    );
                const info = source ? resolveSubagentRowPresentation(source, !!child, m) : null;
                const title = source?.title ? info?.title : item.label;
                const progress = subagentCardDetail(info?.detail || source?.prompt.slice(0, 500));
                const needsUserAction = request !== undefined && child !== null;
                const status =
                  request && child
                    ? request.hasPendingApprovals
                      ? gt`Open approval`
                      : gt`Open question`
                    : destination
                      ? agentStateLabel(destination.state, m)
                      : info?.statusLabel;
                return (
                  <BackgroundAgentCard
                    key={item.taskId}
                    environmentId={target.environmentId}
                    child={child}
                    childThreadId={row.childThreadId}
                    info={info}
                    agent={liveAgent}
                    state={destination?.state}
                    needsUserAction={needsUserAction}
                    onOpen={() => {
                      if (child) openThread(child, item.label);
                    }}
                    progress={progress && progress !== title ? progress : null}
                    status={status ?? null}
                    title={title ?? item.label}
                  />
                );
              })}
            </View>
          ) : null}
          {work.length ? (
            <View
              className={cn(
                minimal ? "my-2 overflow-hidden rounded-[14px] bg-raised" : "gap-3 py-3",
                !minimal && agents.length > 0 && "border-t-hairline border-border-subtle",
              )}
            >
              {work.map(({ item, pending, turnItem }, index) => {
                const execution = turnItem?.type === "command_execution" ? turnItem : null;
                const command = commandDisplayText(pending?.command ?? execution?.input ?? "");
                const title =
                  command && (!pending?.description || command === item.label) ? null : item.label;
                const actionLabel =
                  title ?? gt({ context: "noun, a running shell command" })`Command`;
                const elapsed = turnItem?.startedAt ? <AgentElapsed subagent={turnItem} /> : null;
                const showStop = execution?.status === "running";
                return (
                  <RaisedSurface
                    key={item.taskId}
                    className={minimal ? "gap-2 rounded-none p-3" : "gap-3 overflow-hidden p-3.5"}
                    style={
                      minimal
                        ? { boxShadow: "none", borderWidth: 0, borderTopWidth: index ? 0.5 : 0 }
                        : undefined
                    }
                  >
                    <View className="flex-row items-center gap-2">
                      <View
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full",
                          item.needsUserAction ? "bg-primary" : "bg-foreground-muted",
                        )}
                      />
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text className="font-t3-medium text-sm" numberOfLines={2}>
                          {actionLabel}
                        </Text>
                        <Text
                          className={cn(
                            "text-xs",
                            item.needsUserAction ? "text-primary-text" : "text-foreground-muted",
                          )}
                        >
                          {backgroundStatusLabel(turnItem, pending, m)}
                        </Text>
                      </View>
                      {elapsed}
                    </View>
                    {command || execution ? (
                      <View
                        className={
                          minimal
                            ? "overflow-hidden rounded-lg bg-md-code-bg"
                            : "overflow-hidden rounded-xl bg-subtle"
                        }
                      >
                        {command ? (
                          <BackgroundCommand command={command} theme={themeAppearance} />
                        ) : null}
                        {streams && execution?.status === "running" ? (
                          <ThreadCommandOutput
                            environmentId={target.environmentId}
                            threadId={pending?.sourceThreadId ?? execution.threadId}
                            itemId={execution.id}
                            themeAppearance={themeAppearance}
                            resizeLabel={title ?? command.slice(0, 100)}
                          />
                        ) : execution?.output ? (
                          <Text
                            selectable
                            className="px-3 py-2 font-mono text-2xs text-foreground-muted"
                          >
                            {outputTail(execution.output)}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}
                    {showStop ? (
                      <BackgroundWorkStopButton
                        environmentId={target.environmentId}
                        threadId={target.threadId}
                      />
                    ) : null}
                  </RaisedSurface>
                );
              })}
            </View>
          ) : null}
          {count > 0 ? (
            <View className={cn(rows.length > 0 && "border-t-hairline border-border-subtle pt-1")}>
              <View className="min-h-11 flex-row items-center justify-between gap-2">
                <Text accessibilityRole="header" className="shrink font-t3-medium text-sm">
                  {gt`${plural({ count }, { one: part`Watching ${{ count }} pull request`, other: part`Watching ${{ count }} pull requests` })}`}
                </Text>
                {count > 3 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    className="min-h-14 justify-center active:opacity-60"
                    onPress={() => setExpanded(!expanded)}
                  >
                    <Text className="text-xs text-foreground-muted">
                      {expanded ? gt`Show less` : gt`Show ${{ count: count - 3 }} more`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {watchRows.slice(0, 3)}
              <LayoutAnimationConfig skipEntering>
                {expanded && count > 3 ? (
                  <Animated.View entering={FADE_IN} exiting={FADE_OUT}>
                    {watchRows.slice(3)}
                  </Animated.View>
                ) : null}
              </LayoutAnimationConfig>
            </View>
          ) : null}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function BackgroundAgentCard(props: {
  readonly environmentId: EnvironmentId;
  readonly child: SubagentThreadTarget | null;
  readonly childThreadId: ThreadId | null;
  readonly info: SubagentRowPresentation | null;
  readonly agent: OrchestrationV2Subagent | undefined;
  readonly state: MinimalAgentState | undefined;
  readonly needsUserAction: boolean;
  readonly onOpen: () => void;
  readonly progress: string | null;
  readonly status: string | null;
  readonly title: string;
}) {
  const gt = useGT();
  const minimal = useMinimalTranscript();
  const stop = useSubagentStop({
    environmentId: props.environmentId,
    subagent: props.agent ?? null,
    childThreadId: props.childThreadId,
    active: true,
  });
  return (
    <RaisedSurface
      className={minimal ? "gap-2 rounded-none p-3" : "gap-3 overflow-hidden px-4 py-3.5"}
      style={minimal ? { boxShadow: "none", borderWidth: 0, borderTopWidth: 0.5 } : undefined}
    >
      <View className="flex-row items-start gap-3">
        <View className="mt-1.5">
          {props.state ? (
            <AgentGlyph state={props.state} />
          ) : (
            <SubagentStatusDot tone={props.info?.tone ?? "stopped"} />
          )}
        </View>
        <Pressable
          accessibilityRole={props.child ? "link" : "text"}
          accessibilityLabel={[props.title, props.progress, props.status]
            .filter(Boolean)
            .join(", ")}
          disabled={!props.child}
          onPress={props.onOpen}
          className={minimal ? "min-h-[44px] min-w-0 flex-1 gap-0.5" : "min-w-0 flex-1 gap-1"}
        >
          <View className="flex-row items-center gap-2">
            <Text numberOfLines={2} className="min-w-0 flex-1 font-t3-medium text-sm">
              {props.title}
            </Text>
            {props.agent?.startedAt ? <AgentElapsed subagent={props.agent} /> : null}
          </View>
          {minimal && props.status && !props.needsUserAction ? (
            <Text className="text-[13px] leading-[18px] text-foreground-muted">{props.status}</Text>
          ) : null}
          {props.progress ? (
            <Text numberOfLines={2} className="text-xs text-foreground-muted">
              {props.progress}
            </Text>
          ) : null}
          {!minimal && props.agent?.model ? (
            <Text numberOfLines={1} className="text-xs text-foreground-muted">
              {props.agent.model}
            </Text>
          ) : null}
        </Pressable>
      </View>
      {props.needsUserAction || stop ? (
        <View className="flex-row items-center justify-end gap-2">
          {props.needsUserAction && props.status ? (
            <Button
              accessibilityLabel={props.status}
              icon="arrow.up.right"
              label={props.status}
              onPress={props.onOpen}
              size="compact"
              tone="primary"
            />
          ) : null}
          {stop ? (
            <Button
              accessibilityLabel={stop.accessibilityLabel}
              disabled={stop.disabled}
              icon="stop.fill"
              label={gt({ context: "verb, button" })`Stop`}
              onPress={stop.onPress}
              size="compact"
              tone="danger"
            />
          ) : null}
        </View>
      ) : !minimal && props.status ? (
        <Text className="text-xs text-foreground-muted">{props.status}</Text>
      ) : null}
    </RaisedSurface>
  );
}

function BackgroundWorkStopButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canStop = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const [stopping, setStopping] = useState(false);
  if (!canStop) return null;

  const stop = async () => {
    const result = await interruptTurn({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    });
    setStopping(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not stop background work`,
      errorDisplayMessage(error, messages) ?? gt`Try again.`,
    );
  };
  return (
    <View className="items-end">
      <Button
        label={gt({ context: "verb, button" })`Stop`}
        icon="stop.fill"
        tone="danger"
        size="compact"
        loading={stopping}
        onPress={() =>
          Dialog.confirm({
            title: gt`Stop background work?`,
            message: gt`This interrupts the current run and stops its background work.`,
            confirmText: gt({ context: "verb, confirm button" })`Stop`,
            destructive: true,
            onConfirm: () => {
              setStopping(true);
              void stop();
            },
          })
        }
      />
    </View>
  );
}

function BackgroundCommand({ command, theme }: { command: string; theme: "light" | "dark" }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const minimal = useMinimalTranscript();
  const [clipped, setClipped] = useState(false);
  const toggleLabel = expanded ? gt`Show less` : gt`Show more`;
  return (
    <View className="flex-row items-start gap-2 bg-row-hover px-3 py-2">
      <Pressable
        disabled={!clipped}
        accessibilityRole={clipped ? "button" : "text"}
        accessibilityLabel={clipped ? [toggleLabel, command.slice(0, 100)].join(", ") : command}
        accessibilityState={clipped ? { expanded } : {}}
        onPress={() => setExpanded(!expanded)}
        className="min-w-0 flex-1 flex-row gap-2 active:opacity-70"
      >
        <Text className="font-mono text-2xs leading-normal text-foreground-muted">$</Text>
        <View className="min-w-0 flex-1">
          <CommandCodeText
            className={minimal ? "font-mono text-[13px] leading-[19px]" : undefined}
            command={command}
            theme={theme}
            numberOfLines={clipped && !expanded ? 4 : undefined}
            onTextLayout={
              clipped && !expanded
                ? undefined
                : (event) => setClipped(event.nativeEvent.lines.length > 4)
            }
          />
          {clipped ? (
            <Text className="pt-1 text-xs text-foreground-muted">{toggleLabel}</Text>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}

function WatchRow({
  link,
  showRepository,
  onOpen,
}: {
  link: ThreadPullRequestLink;
  showRepository: boolean;
  onOpen: (url: string) => Promise<boolean>;
}) {
  const m = useMessages();
  const gt = useGT();
  const pr = link.snapshot;
  const state = pr ? pullRequestStatus(pr, m) : null;
  const checks =
    pr?.state === "open" && pr.checksState ? pullRequestChecksStatus(pr.checksState) : null;
  const conflict = pr ? pullRequestConflict(pr, m) : null;
  const review =
    pr?.state === "open" && pr.reviewDecision
      ? pullRequestListReviewStatus(
          { reviewDecision: pr.reviewDecision, viewerReviewRequested: false },
          m,
        )
      : null;
  const reviewLabel =
    pr?.reviewDecision === "changes-requested" ? review?.accessibleLabel : review?.label;
  const title = pr?.title ?? `${link.repository} #${link.number}`;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => void onOpen(link.url)}
      accessibilityLabel={[
        title,
        link.repository,
        state?.label,
        conflict?.label,
        review?.accessibleLabel,
        checks
          ? pr?.checksState === "passing"
            ? gt`checks passing`
            : pr?.checksState === "failing"
              ? gt`checks failing`
              : gt`checks pending`
          : null,
      ]
        .filter(Boolean)
        .join(", ")}
      className="min-h-14 flex-row items-center gap-2.5 py-1.5 active:opacity-60"
    >
      {state ? <SymbolView name={state.icon} size={16} tintColorClassName={state.tint} /> : null}
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="font-t3-medium text-sm" numberOfLines={2}>
          {title}
        </Text>
        <View className="flex-row items-center gap-2">
          <PullRequestDiffStats
            additions={pr?.additions ?? 0}
            deletions={pr?.deletions ?? 0}
            compact
          />
          {showRepository && pr?.title ? (
            <Text className="shrink text-2xs text-foreground-muted" numberOfLines={1}>
              {link.repository}
            </Text>
          ) : null}
          {conflict || review ? (
            <Text
              numberOfLines={1}
              className={cn(
                "shrink text-2xs",
                conflict ? "text-danger-foreground" : "text-foreground-muted",
              )}
            >
              {conflict?.label ?? reviewLabel}
            </Text>
          ) : null}
        </View>
      </View>
      {checks ? <SymbolView name={checks.icon} size={15} tintColorClassName={checks.tint} /> : null}
    </Pressable>
  );
}
