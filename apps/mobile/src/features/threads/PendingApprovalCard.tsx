import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useMinimalTranscript } from "./SubagentRow";
import Animated, {
  LayoutAnimationConfig,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { FADE_IN, FADE_OUT, MotionStage, MotionSwap } from "../../components/ui/Motion";
import { Button, type ButtonProps } from "../../components/ui/Button";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderApprovalDecision,
  ProviderApprovalOption,
} from "@t3tools/contracts/providerPolicy";
import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PROJECT_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_QUESTION,
  pushHooksApprovalRows,
} from "@t3tools/client-runtime/state/thread-requests";
import { approvalView } from "@t3tools/client-runtime/work-log/approval-view";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { T, msg, useGT, useMessages } from "gt-react-native";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { type LayoutChangeEvent, View, useWindowDimensions } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { EdgeFadeScroll } from "../../components/ui/EdgeFadeScroll";
import { PressScale } from "../../components/ui/PressScale";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { cn } from "../../lib/cn";
import { useSelectedThreadPendingRequests } from "../../state/use-thread-detail";
import { useThreadSelection } from "../../state/use-thread-selection";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { DiffCounts, ThreadFileChangeDiff } from "./thread-file-change-diff";
import {
  buildThreadFileChangeContent,
  threadFileChangeCounts,
} from "./thread-file-change-diff-model";
import { useApprovalFileChange } from "./approval-file-change";
import { ApprovalRequestBody } from "./ApprovalRequestBody";
import { approvalQuestionTitle } from "./pendingRequestPresentation";
import type { PendingApproval } from "@t3tools/client-runtime/work-log/thread-feed";
import { useEnvironmentScope } from "../../state/session";

const approvalTitles = {
  command: msg`Command`,
  "file-read": msg`Read file`,
  "file-change": msg`File change`,
  "mcp-elicitation": msg`MCP request`,
  permission: msg`Permissions`,
};

/** What the card and the space around it add to the question, the request and the answers. */
const CARD_CHROME = 72;
const BODY_LEAST = 96;

export interface PendingApprovalCardProps {
  readonly environmentId: EnvironmentId;
  readonly canOperateThread: boolean;
  readonly approval: PendingApproval;
  /** The room for the card. A long request scrolls between the question and its answers. */
  readonly maxHeight: Pick<SharedValue<number>, "get">;
  readonly respondingApprovalId: RuntimeRequestId | null;
  readonly threadId?: ThreadId;
  /** The thread that asks, when it is not the one on screen. */
  readonly from?: string;
  readonly approvalPosition?: { readonly index: number; readonly total: number };
  readonly onNext?: () => void;
  readonly onRespond: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

export function PendingApprovalCard(props: PendingApprovalCardProps) {
  const gt = useGT();
  const m = useMessages();
  const canRememberApproval = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const minimal = useMinimalTranscript();
  const { fontScale, width } = useWindowDimensions();
  const selection = useThreadSelection();
  const threadRef =
    props.threadId !== undefined
      ? { environmentId: props.environmentId, threadId: props.threadId }
      : selection.selectedThreadRef?.environmentId === props.environmentId
        ? selection.selectedThreadRef
        : null;
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const pendingRequests = useSelectedThreadPendingRequests();
  const options: ReadonlyArray<ProviderApprovalOption> = props.approval.options ?? [
    { decision: "accept", label: gt`Allow once` },
    { decision: "acceptForSession", label: gt`Allow session` },
    {
      decision: "decline",
      label: gt({ context: "verb, rejects the approval request" })`Decline`,
    },
  ];
  const warning = options.find((option) => option.warning)?.warning;
  const canRespond = props.approval.responseCapability === "live";
  const parentResponding = props.respondingApprovalId === props.approval.requestId;
  const [sendingDecision, setSendingDecision] = useState<ProviderApprovalDecision | null>(null);
  const disabled = !canRespond || parentResponding || sendingDecision !== null;
  const [explanationOpen, setExplanationOpen] = useState(false);
  // T3 Code's own question reads as the app asking: a plain sentence, then what it names.
  const { pushHooks } = props.approval;
  const view = approvalView(props.approval, m);
  // A tool's own arguments carry the change; other agents send only the path.
  const laidOut = view.kind === "edit" || view.kind === "write";
  // An older server calls every request from omp a command.
  const requestKind = laidOut ? "file-change" : props.approval.requestKind;
  // A tool the agent names says more than "Run this command?".
  const question =
    view.kind === "code" || view.kind === "tool" ? view.title : approvalQuestionTitle(requestKind);
  const pendingApprovalIndex =
    pendingRequests?.approvals.findIndex(
      (approval) => approval.requestId === props.approval.requestId,
    ) ?? -1;
  const position =
    props.approvalPosition ??
    (threadRef !== null &&
    selection.selectedThreadRef?.environmentId === props.environmentId &&
    pendingApprovalIndex >= 0
      ? { index: pendingApprovalIndex, total: pendingRequests?.approvals.length ?? 0 }
      : null);
  const positionLabel =
    position !== null && position.total > 1
      ? gt`${{ current: position.index + 1 }} of ${{ total: position.total }}`
      : null;
  const isFile =
    view.kind !== "tool" && (requestKind === "file-change" || requestKind === "file-read");
  const detailPath = isFile ? (view.path ?? (laidOut ? "" : view.body.trim())) : "";
  const { item: fileChange, isPending: fileChangePending } = useApprovalFileChange(
    threadRef,
    props.approval,
  );
  const absolutePath = detailPath || fileChange?.fileName || "";
  // Only a path inside the project is shortened, so one outside it stands out in full.
  const filePath = workspaceRelativeFilePath(absolutePath, selectedThreadCwd) ?? absolutePath;
  const fileName = filePath.split(/[\\/]/u).at(-1) || gt`File name unavailable`;
  const folder = fileName === filePath ? "" : filePath.slice(0, -fileName.length);
  const hasChangePreview =
    fileChange !== undefined && buildThreadFileChangeContent(fileChange).kind === "diff";
  const filteredOptions = options.filter(
    (option) => option.scope !== "project" || canRememberApproval,
  );
  const allowOnceOption = filteredOptions.find((option) => option.decision === "accept");
  const declineOption = filteredOptions.find((option) => option.decision === "decline");
  const sessionOption = filteredOptions.find((option) => option.decision === "acceptForSession");
  const additionalOptions = filteredOptions.filter(
    (option) => option !== allowOnceOption && option !== declineOption && option !== sessionOption,
  );
  const decisionLabel = (option: ProviderApprovalOption) =>
    option.scope === "project"
      ? m(PROJECT_APPROVAL_LABEL)
      : option.decision === "accept"
        ? gt`Allow once`
        : option.decision === "acceptForSession"
          ? gt`Allow for this session`
          : option.label;
  const stackedActions =
    fontScale >= 1.3 ||
    width < 360 ||
    (minimal && declineOption !== undefined && decisionLabel(declineOption).length > 14) ||
    (allowOnceOption !== undefined && decisionLabel(allowOnceOption).length > 16);
  const respond = async (option: ProviderApprovalOption) => {
    if (disabled || !props.canOperateThread) return;
    setSendingDecision(option.decision);
    void (option.decision === "decline"
      ? Haptics.selectionAsync()
      : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
    await props
      .onRespond(props.approval.requestId, option.decision)
      .finally(() => setSendingDecision(null));
  };
  const decisionButton = (option: ProviderApprovalOption, tone: ButtonProps["tone"]) =>
    minimal ? (
      <PressScale
        key={option.decision}
        accessibilityRole="button"
        accessibilityLabel={decisionLabel(option)}
        accessibilityState={{
          busy: sendingDecision === option.decision,
          disabled: disabled || !props.canOperateThread,
        }}
        disabled={disabled || !props.canOperateThread}
        onPress={() => void respond(option)}
        className={cn(
          "rounded-xl",
          tone === "primary"
            ? "bg-primary"
            : tone === "secondary"
              ? "bg-secondary"
              : "bg-transparent",
          (disabled || !props.canOperateThread) && "opacity-60",
        )}
        contentClassName="min-h-[48px] items-center justify-center px-3 py-2"
      >
        {sendingDecision === option.decision ? (
          <AppActivityIndicator />
        ) : (
          <Text
            className={cn(
              "text-center font-t3-medium text-sm",
              tone === "primary"
                ? "text-primary-foreground"
                : tone === "secondary"
                  ? "text-secondary-foreground"
                  : "text-foreground-secondary",
            )}
          >
            {decisionLabel(option)}
          </Text>
        )}
      </PressScale>
    ) : (
      <Button
        key={option.decision}
        label={decisionLabel(option)}
        tone={tone}
        disabled={disabled || !props.canOperateThread}
        loading={sendingDecision === option.decision}
        onPress={() => void respond(option)}
        fullWidth
      />
    );
  const { maxHeight } = props;
  const questionHeight = useSharedValue(24);
  const answersHeight = useSharedValue(104);
  // Each size here moves the other rows, and rounding to whole pixels would send that in circles.
  const measure = (height: SharedValue<number>) => (event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.height;
    if (Math.abs(next - height.get()) >= 1) height.set(next);
  };
  const bodyStyle = useAnimatedStyle(() => ({
    maxHeight: Math.max(
      BODY_LEAST,
      maxHeight.get() - questionHeight.get() - answersHeight.get() - CARD_CHROME,
    ),
  }));
  return (
    <LayoutAnimationConfig skipEntering>
      <MotionStage phase={props.approval.requestId}>
        <RaisedSurface
          floating={!minimal}
          className={minimal ? "gap-2.5 rounded-2xl p-3.5" : "gap-3 px-5 pb-3 pt-5"}
          style={minimal ? { boxShadow: "none", borderWidth: 1 } : undefined}
        >
          <View className="flex-row items-baseline gap-3" onLayout={measure(questionHeight)}>
            {minimal ? (
              <SymbolView
                name="exclamationmark.shield"
                size={16}
                tintColorClassName="accent-warning-foreground"
              />
            ) : null}
            <Text
              className={
                minimal
                  ? "min-w-0 flex-1 font-t3-medium text-base"
                  : "min-w-0 flex-1 font-t3-medium text-lg text-foreground"
              }
            >
              {pushHooks
                ? m(PUSH_HOOKS_APPROVAL_QUESTION)
                : question === null
                  ? (props.approval.appName ?? m(approvalTitles[props.approval.requestKind]))
                  : m(question)}
            </Text>
            {positionLabel !== null ? (
              <PressScale
                accessibilityRole="button"
                accessibilityLabel={gt`Next approval`}
                disabled={props.onNext === undefined}
                hitSlop={14}
                onPress={props.onNext}
              >
                <MotionSwap value={positionLabel} blend>
                  {(label) => (
                    <Text className="shrink-0 font-sans text-xs text-foreground-muted tabular-nums">
                      {label}
                    </Text>
                  )}
                </MotionSwap>
              </PressScale>
            ) : null}
          </View>
          <Animated.View style={bodyStyle}>
            <EdgeFadeScroll
              className="grow-0"
              contentContainerClassName={minimal ? "gap-2.5" : "gap-3"}
              keyboardShouldPersistTaps="handled"
              alwaysBounceVertical={false}
            >
              {props.from ? (
                <Text className="font-sans text-sm text-foreground-muted" numberOfLines={1}>
                  {props.from}
                </Text>
              ) : null}
              {view.purpose ? (
                <Text className="font-sans text-sm text-foreground-secondary" numberOfLines={3}>
                  {view.purpose}
                </Text>
              ) : null}
              {props.approval.appName && question !== null ? (
                <Text className="font-sans text-sm text-foreground-secondary">
                  {props.approval.appName}
                </Text>
              ) : null}
              {isFile ? (
                <View className="gap-2.5">
                  <View className="gap-0.5">
                    <View className="flex-row items-baseline gap-2">
                      <Text selectable className="shrink font-t3-medium text-base text-foreground">
                        {fileName}
                      </Text>
                      {fileChange ? <DiffCounts {...threadFileChangeCounts(fileChange)} /> : null}
                    </View>
                    {folder ? (
                      <Text
                        selectable
                        className="font-mono text-xs leading-5 text-foreground-muted"
                      >
                        {folder}
                      </Text>
                    ) : null}
                  </View>
                  {hasChangePreview && fileChange !== undefined ? (
                    <ThreadFileChangeDiff
                      item={fileChange}
                      accessibilityLabel={gt`Changes to ${{ fileName }}`}
                    />
                  ) : props.approval.requestKind === "file-change" &&
                    !laidOut &&
                    !fileChangePending ? (
                    <Text className="text-sm text-foreground-muted">
                      <T>The agent sent no preview of this edit.</T>
                    </Text>
                  ) : null}
                </View>
              ) : null}
              {pushHooks ? (
                <View className="gap-1.5">
                  {pushHooksApprovalRows(pushHooks, m).map((row, index) => (
                    // oxlint-disable-next-line react/no-array-index-key -- rows never reorder and two hooks may read alike
                    <View key={index} className="gap-0.5">
                      <Text className="font-sans text-xs text-foreground-muted">{row.label}</Text>
                      <Text selectable className="font-sans text-sm leading-normal text-foreground">
                        {row.name ? `${row.name}  ` : null}
                        <Text className="font-mono text-sm text-foreground">{row.code}</Text>
                      </Text>
                    </View>
                  ))}
                </View>
              ) : (laidOut ? !hasChangePreview : detailPath === "") ? (
                <ApprovalRequestBody
                  view={view}
                  mono={
                    props.approval.requestKind !== "permission" &&
                    props.approval.requestKind !== "mcp-elicitation"
                  }
                />
              ) : null}
              {props.approval.reason ? (
                <Text className="font-sans text-sm text-foreground-secondary">
                  {props.approval.reason}
                </Text>
              ) : null}
              {props.approval.fullAccessOverride ? (
                <PressScale
                  accessibilityRole="button"
                  accessibilityState={{ expanded: explanationOpen }}
                  className="min-h-12 justify-center"
                  hitSlop={4}
                  onPress={() => setExplanationOpen((open) => !open)}
                >
                  <Text className="font-t3-medium text-xs text-foreground-secondary underline">
                    {m(FULL_ACCESS_OVERRIDE_QUESTION)}
                  </Text>
                  {explanationOpen ? (
                    <Animated.View entering={FADE_IN} exiting={FADE_OUT}>
                      <Text className="mt-1 font-sans text-xs leading-normal text-foreground-muted">
                        {fullAccessOverrideExplanation(props.approval.fullAccessOverride, m)}
                      </Text>
                    </Animated.View>
                  ) : null}
                </PressScale>
              ) : null}
              {!canRespond ? (
                <Text className="font-sans text-sm text-foreground-muted">
                  <T>
                    The provider process for this request is no longer available. Interrupt or
                    restart the run to continue.
                  </T>
                </Text>
              ) : null}
              {warning ? (
                <Animated.View entering={FADE_IN} exiting={FADE_OUT}>
                  <Text className="font-sans text-xs leading-normal text-warning-foreground">
                    {warning}
                  </Text>
                </Animated.View>
              ) : null}
            </EdgeFadeScroll>
          </Animated.View>
          <View className={minimal ? "gap-2" : "gap-1 pt-1"} onLayout={measure(answersHeight)}>
            {allowOnceOption !== undefined && declineOption !== undefined && !stackedActions ? (
              <View className="flex-row items-center gap-2">
                <View className="min-w-0 flex-1">{decisionButton(declineOption, "secondary")}</View>
                <View className={minimal ? "min-w-0 flex-1" : "min-w-0 flex-[1.5]"}>
                  {decisionButton(allowOnceOption, "primary")}
                </View>
              </View>
            ) : (
              <View className="gap-2">
                {allowOnceOption ? decisionButton(allowOnceOption, "primary") : null}
                {declineOption ? decisionButton(declineOption, "secondary") : null}
              </View>
            )}
            {sessionOption ? decisionButton(sessionOption, "quiet") : null}
            {additionalOptions.map((option) => decisionButton(option, "quiet"))}
          </View>
          {!props.canOperateThread ? (
            <Text className="font-sans text-xs text-foreground-muted">
              <T>This connection cannot respond to approvals.</T>
            </Text>
          ) : null}
        </RaisedSurface>
      </MotionStage>
    </LayoutAnimationConfig>
  );
}
