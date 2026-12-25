import { MotionStage, MotionSwap, FADE_IN, FADE_OUT } from "../../components/ui/Motion";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import {
  defaultWorkflowListTab,
  groupWorkflowRuns,
  listedWorkflowRuns,
  workflowChip,
  workflowQuestionKinds,
  workflowRunAsksKind,
  workflowRunLists,
  workflowRunNow,
  workflowRunState,
  type WorkflowListTab,
  type WorkflowRunNode,
  type WorkflowRunTone,
} from "@t3tools/client-runtime/workflows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowRunsSnapshot } from "@t3tools/contracts/workflow";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { RelativeTime } from "../../components/RelativeTime";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { cn } from "../../lib/cn";
import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkflowSubjectOpener, workflowSubjectLine } from "./WorkflowSubject";

const TABS = [
  {
    value: "needs-you",
    label: msg({ context: "tab, workflow runs waiting on the user" })`Needs you`,
  },
  { value: "running", label: msg({ context: "tab, workflow runs under way" })`Running` },
  { value: "all", label: msg({ context: "tab, all workflow runs" })`All` },
] as const satisfies ReadonlyArray<{
  readonly value: WorkflowListTab;
  readonly label: string | Msg;
}>;

const NOTHING: Record<WorkflowListTab, string> = {
  "needs-you": msg("Nothing waits on you."),
  running: msg("Nothing is running."),
  all: msg("No runs yet."),
};

export const WORKFLOW_TONE_CLASS: Record<WorkflowRunTone, string> = {
  input: "text-primary-text",
  failed: "text-danger-foreground",
  working: "text-primary-text",
  quiet: "text-foreground-muted",
  done: "text-foreground-muted",
};

// The same tone every time for one workflow. Status colors stay out: the row says its own status.
const CHIP_CLASS = [
  "bg-primary/15 text-primary-text",
  "bg-subtle-strong text-foreground-secondary",
  "bg-foreground/10 text-foreground",
] as const;

export function WorkflowChip(props: { readonly name: string }) {
  const chip = workflowChip(props.name);
  const [surface, text] = (CHIP_CLASS[chip.tone % CHIP_CLASS.length] ?? CHIP_CLASS[0]).split(" ");
  return (
    <View className={cn("h-5 w-6 items-center justify-center rounded-md", surface)}>
      <Text className={cn("font-t3-medium text-3xs", text)}>{chip.letters}</Text>
    </View>
  );
}

function RunRow(props: {
  readonly node: WorkflowRunNode;
  readonly onOpen: () => void;
  /** Null when the run has no subject, or one this device cannot open. */
  readonly onOpenSubject: (() => void) | null;
}) {
  const { run } = props.node;
  const m = useMessages();
  const state = workflowRunState(props.node, m);
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={`${run.title}, ${state.word}`}
      interactionClassName="bg-subtle"
      className="gap-1.5 px-[16px] py-3"
      onPress={props.onOpen}
    >
      <View className="flex-row items-start gap-2">
        <Text className="min-w-0 flex-1 font-t3-medium text-base text-foreground" numberOfLines={2}>
          {run.title}
        </Text>
        <View className="flex-row items-center gap-1.5">
          <MotionSwap value={state.tone} icon className="size-3.5 items-center justify-center">
            {(tone) =>
              tone === "working" ? (
                <SymbolView name="agent.working" size={14} tintColorClassName="accent-primary" />
              ) : (
                <View
                  className={cn(
                    "size-1.5 rounded-full",
                    tone === "input"
                      ? "bg-primary"
                      : tone === "failed"
                        ? "bg-danger-foreground"
                        : "bg-foreground-muted",
                  )}
                />
              )
            }
          </MotionSwap>
          <MotionSwap value={state.word} className="items-end justify-center">
            {(word) => (
              <Text
                className={cn("font-t3-medium text-xs", WORKFLOW_TONE_CLASS[state.tone])}
                numberOfLines={1}
              >
                {word}
              </Text>
            )}
          </MotionSwap>
        </View>
      </View>
      <View className="flex-row items-center gap-2">
        <WorkflowChip name={run.workflow} />
        <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
          {run.workflow}
        </Text>
      </View>
      {run.subject === undefined ? null : (
        <Pressable
          accessibilityRole="link"
          disabled={props.onOpenSubject === null}
          onPress={props.onOpenSubject ?? undefined}
          hitSlop={6}
          className="self-start active:opacity-60"
        >
          <Text
            className={cn(
              "text-xs",
              props.onOpenSubject === null ? "text-foreground-secondary" : "text-primary-text",
            )}
            numberOfLines={1}
          >
            {workflowSubjectLine(run.subject)}
          </Text>
        </Pressable>
      )}
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
          {workflowRunNow(props.node, m)}
        </Text>
        <Text className="text-right text-xs text-foreground-muted tabular-nums">
          <RelativeTime timestamp={run.updatedAt} />
        </Text>
      </View>
    </RowPressable>
  );
}

/** One environment's runs in the picked list. */
function EnvironmentRuns(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly snapshot: WorkflowRunsSnapshot;
  readonly tab: WorkflowListTab;
  /** The kind of question to narrow Needs you to; null for every run in it. */
  readonly kind: string | null;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const subjectOpener = useWorkflowSubjectOpener(props.environmentId);
  const [showSkipped, setShowSkipped] = useState(false);
  const { snapshot, tab } = props;
  const visible = listedWorkflowRuns(snapshot.runs, showSkipped);
  const inTab = workflowRunLists(
    groupWorkflowRuns(snapshot.workflows, visible.runs, snapshot.questions),
  )[tab];
  const kind = tab === "needs-you" ? props.kind : null;
  const listed =
    kind === null
      ? inTab
      : inTab.filter((node) => workflowRunAsksKind(snapshot.workflows, node, kind));
  return (
    <LayoutAnimationConfig skipEntering>
      <MotionStage phase={`${tab}:${kind}:${showSkipped}:${listed.length === 0}`}>
        {props.label === null ? null : (
          <Text className="px-[16px] pb-1 pt-3 font-t3-medium text-xs text-foreground-muted">
            {props.label}
          </Text>
        )}
        {listed.length === 0 ? (
          <Text className="px-[16px] py-6 text-center text-sm text-foreground-muted">
            {kind === null ? m(NOTHING[tab]) : gt`No questions of this kind wait on you.`}
          </Text>
        ) : (
          listed.map((node) => (
            <Animated.View key={node.run.runId} entering={FADE_IN} exiting={FADE_OUT}>
              <RunRow
                node={node}
                onOpenSubject={
                  node.run.subject === undefined ? null : subjectOpener(node.run.subject)
                }
                onOpen={() =>
                  navigation.navigate("WorkflowRun", {
                    environmentId: props.environmentId,
                    runId: node.run.runId,
                  })
                }
              />
            </Animated.View>
          ))
        )}
        {tab === "all" && visible.skipped > 0 ? (
          <Pressable
            accessibilityRole="button"
            className="items-center px-[16px] py-4"
            onPress={() => setShowSkipped(!showSkipped)}
          >
            <Text className="text-xs text-foreground-muted">
              {showSkipped ? gt`Hide skipped` : gt`Show ${{ count: visible.skipped }} skipped`}
            </Text>
          </Pressable>
        ) : null}
      </MotionStage>
    </LayoutAnimationConfig>
  );
}

const TAB_ORDER: ReadonlyArray<WorkflowListTab> = ["needs-you", "running", "all"];

/** What waits on a person in each environment, as the kinds of question are counted from. */
const needsYouSources = (snapshots: ReadonlyArray<WorkflowRunsSnapshot>) =>
  snapshots.map((snapshot) => ({
    workflows: snapshot.workflows,
    nodes: workflowRunLists(
      groupWorkflowRuns(
        snapshot.workflows,
        listedWorkflowRuns(snapshot.runs, false).runs,
        snapshot.questions,
      ),
    )["needs-you"],
  }));

/** The Workflows tab: what waits on you first, in every environment this device is connected to. */
export function WorkflowsScreen() {
  const { environments, isReady } = useEnvironments();
  const [tab, setTab] = useState<WorkflowListTab | null>(null);
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const live = useAtomValue(
    serverEnvironment.workflowsLiveAcross(
      JSON.stringify(environments.map((environment) => environment.environmentId)),
    ),
  );
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  if (isReady && environments.length === 0) {
    return (
      <EmptyState
        variant="plain"
        title={gt`No environment connected`}
        detail={gt`Connect an environment to see its workflow runs.`}
      />
    );
  }
  const sections = environments.map((environment) => {
    const result = live.find((entry) => entry.environmentId === environment.environmentId)?.result;
    return {
      environment,
      snapshot: result === undefined ? null : Option.getOrNull(AsyncResult.value(result)),
      error: result?._tag === "Failure" ? formatEnvironmentQueryError(result.cause, m) : null,
    };
  });
  const withRuns = sections.flatMap(({ environment, snapshot }) =>
    snapshot !== null && snapshot.runs.length > 0 ? [{ environment, snapshot }] : [],
  );
  const settled = sections.every(({ snapshot, error }) => snapshot !== null || error !== null);
  // Open on the most pressing list any environment has.
  const opening =
    TAB_ORDER.find((candidate) =>
      withRuns.some(
        ({ snapshot }) =>
          defaultWorkflowListTab(
            groupWorkflowRuns(snapshot.workflows, snapshot.runs, snapshot.questions),
          ) === candidate,
      ),
    ) ?? "all";
  const shown = tab ?? opening;
  // The pick stays when its last question is answered: the rest must not appear in its place.
  const kind =
    shown === "needs-you" && AsyncResult.isSuccess(preferences)
      ? (preferences.value.workflowQuestionKind ?? null)
      : null;
  const kinds =
    shown === "needs-you"
      ? workflowQuestionKinds(needsYouSources(withRuns.map(({ snapshot }) => snapshot)), kind)
      : [];
  const pickKind = (next: string | undefined) => {
    // Held here, so answering the kind's last question does not move the list on.
    setTab("needs-you");
    void savePreferences({ workflowQuestionKind: next });
  };
  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingBottom: insets.bottom + 96 }}
    >
      <MotionStage phase={withRuns.length ? "runs" : settled ? "empty" : "loading"}>
        {sections.flatMap(({ environment, snapshot, error }) =>
          snapshot === null && error !== null
            ? [
                <Text
                  key={`error:${environment.environmentId}`}
                  className="px-[16px] py-3 text-sm text-danger-foreground"
                >
                  {environments.length > 1 ? `${environment.label}: ${error}` : error}
                </Text>,
              ]
            : [],
        )}
        {withRuns.length === 0 ? (
          settled ? (
            <EmptyState
              variant="plain"
              title={gt`No workflow runs yet`}
              detail={gt`A workflow ties agents, code, schedules and questions to you into one run that survives restarts. Write one on your computer, under Workflows, then Definitions.`}
            />
          ) : null
        ) : (
          <>
            <View className="px-[16px] pb-2 pt-3">
              <SegmentedControl
                options={TABS.map((option) => ({ ...option, label: m(option.label) }))}
                selected={shown}
                onSelect={setTab}
                role="tab"
              />
            </View>
            {kinds.length === 0 ? null : (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerClassName="gap-2 px-[16px] pb-2"
              >
                <Chip
                  label={gt({ context: "filter, every kind of workflow question" })`All kinds`}
                  selected={kind === null}
                  onPress={() => pickKind(undefined)}
                />
                {kinds.map((candidate) => (
                  <Chip
                    key={candidate.kind}
                    label={`${
                      candidate.label ??
                      gt({ context: "workflow questions that have no kind" })`Other`
                    } ${candidate.count}`}
                    selected={kind === candidate.kind}
                    onPress={() => pickKind(candidate.kind)}
                  />
                ))}
              </ScrollView>
            )}
            {withRuns.map(({ environment, snapshot }) => (
              <EnvironmentRuns
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={environments.length > 1 ? environment.label : null}
                snapshot={snapshot}
                tab={shown}
                kind={kind}
              />
            ))}
          </>
        )}
      </MotionStage>
    </ScreenScrollView>
  );
}
