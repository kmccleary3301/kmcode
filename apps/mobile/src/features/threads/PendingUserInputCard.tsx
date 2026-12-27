import { useMinimalTranscript } from "./SubagentRow";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { fadeStyle, MotionStage, useMobileMotion } from "../../components/ui/Motion";
import { Button } from "../../components/ui/Button";
import { QuestionAttachments } from "./QuestionAttachments";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadUserInputQuestion } from "@t3tools/client-runtime/state/thread-requests";
import {
  markdownFieldsDirection,
  markdownProseDirection,
  textDirection,
  type TextDirection,
} from "@t3tools/shared/textDirection";
import { useNavigation } from "@react-navigation/native";
import { T, useGT, plural, part } from "gt-react-native";
import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { Platform, Pressable, ScrollView, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ControlPill } from "../../components/ui/ControlPill";
import { PressScale } from "../../components/ui/PressScale";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { cn } from "../../lib/cn";
import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import {
  fileRoutePathSegments,
  resolveFileLinkPath,
  resolveWorkspaceRelativeFilePath,
} from "../files/filePath";
import { appAtomRegistry } from "../../state/atom-registry";
import { useLiveThreadLinkLabels } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import {
  isPendingUserInputOptionSelected,
  resolvePendingUserInputAnswer,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import { pendingUserInputStep } from "./pendingUserInputLayout";
import type { PendingUserInput } from "@t3tools/client-runtime/work-log/thread-feed";

export interface PendingUserInputCardProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly canOperateThread: boolean;
  readonly pendingUserInput: PendingUserInput;
  readonly maxHeight: DerivedValue<number>;
  readonly inFlow: boolean;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onStopThread?: () => void;
  readonly cardProgress: SharedValue<number>;
  readonly cardCoverage: SharedValue<number>;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
  readonly onInputFocusChange?: (focused: boolean) => void;
  readonly drafts: Record<string, PendingUserInputDraftAnswer>;
  readonly answers: Record<string, string | ReadonlyArray<string>> | null;
  readonly respondingUserInputId: RuntimeRequestId | null;
  readonly onSelectOption: (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => void;
  readonly onChangeCustomAnswer: (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => void;
  readonly onSubmit: () => Promise<unknown>;
  readonly onDismiss: () => Promise<unknown>;
}

function proseDirectionStyle(text: string, setDirection: TextDirection | undefined) {
  const direction = textDirection(text);
  return {
    ...(direction ? { direction, writingDirection: direction } : null),
    textAlign: (direction === "rtl") === (setDirection === "rtl") ? "left" : "right",
  } as const;
}

function QuestionText(props: {
  readonly markdown: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null;
  readonly setDirection: TextDirection | undefined;
  readonly preserveSoftBreaks?: boolean;
}) {
  const styles = useMarkdownPreviewStyles();
  const markdown = useLiveThreadLinkLabels(props.markdown, props.environmentId);
  const navigation = useNavigation();
  const openPullRequest = useOpenPullRequest();
  const openLink = (href: string) => {
    const link = resolveMarkdownLinkPresentation(href);
    if (link.kind !== "file") {
      void openPullRequest(href);
      return;
    }
    const path = resolveFileLinkPath(
      props.workspaceRoot,
      link.path,
      appAtomRegistry.get(serverEnvironment.configValueAtom(props.environmentId))?.homeDirectory,
    );
    if (path === null) return;
    navigation.navigate("ThreadFile", {
      environmentId: String(props.environmentId),
      threadId: String(props.threadId),
      path: fileRoutePathSegments(
        projectPanelPath(resolveWorkspaceRelativeFilePath(props.workspaceRoot, path) ?? path),
      ),
      ...(link.line ? { line: String(link.line) } : {}),
    });
  };
  return (
    <SelectableMarkdownText
      markdown={markdown}
      textStyle={styles.nativeTextStyle}
      writingDirection={markdownProseDirection(markdown)}
      // Android's renderer aligns relative to each paragraph's direction.
      textAlign={
        Platform.OS === "android" ? undefined : props.setDirection === "rtl" ? "right" : "left"
      }
      onLinkPress={openLink}
      preserveSoftBreaks={props.preserveSoftBreaks}
    />
  );
}

export function PendingUserInputCard(props: PendingUserInputCardProps) {
  const gt = useGT();
  const { colorScheme } = useControlTheme();
  const minimal = useMinimalTranscript();
  const count = props.pendingUserInput.questions.length;
  const canRespond = props.pendingUserInput.responseCapability !== "not_resumable";
  const isResponding = props.respondingUserInputId === props.pendingUserInput.requestId;
  const responseDisabled = !canRespond || isResponding;
  const [activeStep, setActiveStep] = useState({
    requestId: props.pendingUserInput.requestId,
    index: 0,
  });
  const questionIndex =
    activeStep.requestId === props.pendingUserInput.requestId
      ? Math.min(activeStep.index, Math.max(0, count - 1))
      : 0;
  const question = props.pendingUserInput.questions[questionIndex];
  const draft = question === undefined ? undefined : props.drafts[question.id];
  const currentAnswer =
    question === undefined ? null : resolvePendingUserInputAnswer(question, draft);
  const step = pendingUserInputStep(questionIndex, count);
  const isLastQuestion = questionIndex >= count - 1;
  const canAdvance = isLastQuestion ? props.answers !== null : currentAnswer !== null;
  const setDirection = markdownFieldsDirection(
    props.pendingUserInput.questions.flatMap((question) => [
      question.header,
      question.question,
      ...question.options.flatMap((option) => [option.label, option.description ?? ""]),
    ]),
  );

  const { cardCoverage, cardProgress, maxHeight, inFlow } = props;
  const { reduced } = useMobileMotion();
  const barHeightRef = useRef(0);
  const cardHeightRef = useRef(0);
  const cardHeight = useSharedValue(0);
  const notifyCoverage = () => {
    // The card resizes with the keyboard every frame, so easing each sample would leave the
    // feed inset and floating controls trailing it.
    cardCoverage.set(Math.max(0, cardHeightRef.current - barHeightRef.current));
  };
  const handleBarLayout = (event: LayoutChangeEvent) => {
    barHeightRef.current = event.nativeEvent.layout.height;
    notifyCoverage();
  };
  const handleCardLayout = (event: LayoutChangeEvent) => {
    cardHeightRef.current = event.nativeEvent.layout.height;
    cardHeight.set(event.nativeEvent.layout.height);
    notifyCoverage();
  };
  const cardAnimatedStyle = useAnimatedStyle(() => {
    const progress = cardProgress.value;
    const travel = Platform.OS === "android" ? cardCoverage.value : cardHeight.value;
    return {
      maxHeight: maxHeight.value,
      opacity:
        reduced || inFlow
          ? progress
          : Platform.OS === "android"
            ? Math.min(1, (progress * cardHeight.value) / Math.max(1, cardHeight.value - travel))
            : 1,
      transform: reduced ? [] : [{ translateY: (1 - progress) * travel }],
    };
  });
  // Android hit-tests inside the parent; its height is also the space the card takes below the feed.
  const androidBoundsStyle = useAnimatedStyle(() => ({
    paddingTop: cardCoverage.value * cardProgress.value,
  }));
  const overlayHeightStyle = useAnimatedStyle(() => ({ height: maxHeight.value }));

  const stopButton = (compact: boolean) =>
    props.onStopThread ? (
      <ControlPill
        accessibilityLabel={gt({ context: "verb, stops the thread" })`Stop`}
        icon="stop.fill"
        iconNode={
          compact ? (
            <SymbolView name="stop.fill" size={13} tintColorClassName="accent-danger-foreground" />
          ) : undefined
        }
        variant="danger"
        className={compact ? "size-8 android:size-8" : undefined}
        hitSlop={compact ? 8 : undefined}
        disabled={!props.canOperateThread}
        onPress={props.onStopThread}
      />
    ) : null;
  const bar = (
    <View
      onLayout={handleBarLayout}
      style={inFlow ? { position: "absolute", bottom: 0, width: "100%", opacity: 0 } : undefined}
      pointerEvents={props.collapsed ? "auto" : "none"}
      accessibilityElementsHidden={!props.collapsed}
      importantForAccessibility={props.collapsed ? "auto" : "no-hide-descendants"}
      className="flex-row items-center justify-center gap-2"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${plural(
          { count },
          {
            one: part`Expand user input, ${{ count }} question`,
            other: part`Expand user input, ${{ count }} questions`,
          },
        )}`}
        onPress={props.onToggleCollapsed}
        className="min-h-12 shrink justify-center active:opacity-70"
      >
        <Chip
          glass
          colorScheme={colorScheme}
          label={gt`${plural({ count }, { one: part`${{ count }} question`, other: part`${{ count }} questions` })}`}
          trailingIcon="chevron.up"
        />
      </Pressable>
      {stopButton(true)}
    </View>
  );
  const card = (
    <Animated.View
      onLayout={handleCardLayout}
      pointerEvents={props.collapsed ? "none" : "auto"}
      accessibilityElementsHidden={props.collapsed}
      importantForAccessibility={props.collapsed ? "no-hide-descendants" : "auto"}
      className="gap-3"
      style={cardAnimatedStyle}
    >
      <RaisedSurface
        floating={!minimal}
        className={minimal ? "min-h-0 shrink gap-2.5 rounded-2xl p-3.5" : "gap-3 p-5"}
        style={minimal ? { boxShadow: "none", borderWidth: 1 } : undefined}
      >
        <MotionStage phase={question?.id ?? ""} className="min-h-0 shrink">
          <ScrollView
            bounces={false}
            className="min-h-0"
            contentContainerClassName="gap-2.5 pb-1"
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            showsVerticalScrollIndicator
            style={{ flexShrink: 1 }}
          >
            {!canRespond ? (
              <Text className="font-sans text-sm text-foreground-muted">
                <T>
                  The provider process for this request is no longer available. Interrupt or restart
                  the run to continue.
                </T>
              </Text>
            ) : null}
            {step !== null ? (
              <View className="min-h-11 flex-row items-center justify-between gap-3">
                <Text className="font-sans text-xs text-foreground-muted tabular-nums">
                  {gt`Question ${{ current: step.current }} of ${{ total: step.total }}`}
                </Text>
                {questionIndex > 0 ? (
                  <Button
                    label={gt`Previous`}
                    tone="text"
                    disabled={responseDisabled}
                    onPress={() =>
                      setActiveStep({
                        requestId: props.pendingUserInput.requestId,
                        index: questionIndex - 1,
                      })
                    }
                  />
                ) : null}
              </View>
            ) : null}
            {question !== undefined ? (
              <View key={question.id} className="gap-3">
                {question.header.trim() && question.header.trim() !== question.question.trim() ? (
                  <Text
                    className="-mb-2 text-xs font-t3-medium text-foreground-muted"
                    style={proseDirectionStyle(question.header, setDirection)}
                  >
                    {question.header}
                  </Text>
                ) : null}
                <QuestionText
                  markdown={question.question}
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                  workspaceRoot={props.workspaceRoot}
                  setDirection={setDirection}
                  preserveSoftBreaks
                />
                {question.multiSelect ? (
                  <Text textRole="footnote" className="text-foreground-secondary">
                    <T>Select all that apply</T>
                  </Text>
                ) : null}
                <View className="gap-2">
                  {question.options.map((option) => {
                    const optionValue = option.value ?? option.label.trim();
                    const selected = isPendingUserInputOptionSelected(question, draft, optionValue);
                    const description =
                      option.description !== option.label ? option.description : undefined;
                    return (
                      <PressScale
                        key={optionValue}
                        accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                        accessibilityState={{ checked: selected, disabled: responseDisabled }}
                        disabled={responseDisabled}
                        className={minimal ? "rounded-[10px]" : "rounded-[14px]"}
                        contentClassName={minimal ? "rounded-[10px]" : "rounded-[14px]"}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          props.onSelectOption(
                            props.pendingUserInput.requestId,
                            question,
                            optionValue,
                          );
                        }}
                      >
                        <View
                          className={cn(
                            minimal
                              ? "min-h-12 flex-row items-center gap-2 rounded-[10px] px-3 py-2.5"
                              : "min-h-14 flex-row items-center gap-3 rounded-[14px] px-4 py-3",
                            "bg-subtle",
                            responseDisabled && !(isResponding && selected) && "opacity-45",
                          )}
                        >
                          <Animated.View
                            pointerEvents="none"
                            className={
                              minimal
                                ? "absolute inset-0 rounded-[10px] border border-focus bg-primary/15"
                                : "absolute inset-0 rounded-[14px] bg-primary/15"
                            }
                            style={fadeStyle(selected)}
                          />
                          <View className="min-w-0 flex-1 gap-0.5">
                            <Text
                              textRole="body"
                              className={
                                minimal ? "font-t3-medium text-[14px] leading-5" : undefined
                              }
                              style={proseDirectionStyle(option.label, setDirection)}
                            >
                              {option.label}
                            </Text>
                            {description ? (
                              <Text
                                textRole="footnote"
                                className={
                                  minimal
                                    ? "text-[13px] leading-[18px] text-foreground-secondary"
                                    : "text-foreground-secondary"
                                }
                                style={proseDirectionStyle(description, setDirection)}
                              >
                                {description}
                              </Text>
                            ) : null}
                          </View>
                          <Animated.View
                            pointerEvents="none"
                            aria-hidden
                            className="size-6 items-center justify-center rounded-full bg-primary/15"
                            style={fadeStyle(selected)}
                          >
                            <SymbolView
                              name="checkmark"
                              size={16}
                              tintColorClassName="accent-primary-text"
                              type="monochrome"
                              weight="semibold"
                            />
                          </Animated.View>
                        </View>
                        {option.preview ? (
                          <View className="px-4 pb-3">
                            <QuestionText
                              markdown={option.preview}
                              environmentId={props.environmentId}
                              threadId={props.threadId}
                              workspaceRoot={props.workspaceRoot}
                              setDirection={setDirection}
                              preserveSoftBreaks
                            />
                          </View>
                        ) : null}
                      </PressScale>
                    );
                  })}
                </View>
                {question.allowCustomAnswer !== false ? (
                  <View className="gap-1.5 pt-1">
                    <Text className="font-t3-medium text-sm text-foreground-secondary">
                      <T>Your answer</T>
                    </Text>
                    <QuestionAttachments
                      key={`${props.pendingUserInput.requestId}:${question.id}`}
                      requestId={props.pendingUserInput.requestId}
                      question={question}
                      questions={props.pendingUserInput.questions}
                      disabled={responseDisabled}
                      value={draft?.customAnswer ?? ""}
                      onChangeText={(value) =>
                        props.onChangeCustomAnswer(
                          props.pendingUserInput.requestId,
                          question.id,
                          value,
                        )
                      }
                      onInputFocusChange={props.onInputFocusChange}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}
          </ScrollView>
        </MotionStage>
        <View className="flex-row items-center gap-3">
          <ControlPill
            accessibilityLabel={gt`Collapse user input`}
            icon="chevron.down"
            onPress={props.onToggleCollapsed}
          />
          <View className="min-w-0 flex-1">
            <Button
              label={isLastQuestion ? gt`Send answer` : gt`Next`}
              fullWidth
              tone={canAdvance ? "primary" : "secondary"}
              loading={isLastQuestion && isResponding}
              disabled={!props.canOperateThread || responseDisabled || !canAdvance}
              onPress={() => {
                if (isLastQuestion) void props.onSubmit();
                else
                  setActiveStep({
                    requestId: props.pendingUserInput.requestId,
                    index: questionIndex + 1,
                  });
              }}
            />
          </View>
          {stopButton(false)}
        </View>
        {props.pendingUserInput.dismissible ? (
          <Button
            label={gt`Dismiss without answering`}
            tone="quiet"
            fullWidth
            loading={isResponding}
            disabled={isResponding}
            onPress={() => void props.onDismiss()}
          />
        ) : null}
        {!props.canOperateThread ? (
          <Text className="font-sans text-xs text-foreground-tertiary">
            <T>This connection cannot submit answers.</T>
          </Text>
        ) : null}
      </RaisedSurface>
    </Animated.View>
  );
  // An existing question sizes the opening page in Yoga's first pass. Measure
  // the collapsed bar alongside it so the first toggle can slide as usual.
  return (
    <Animated.View
      className="relative"
      style={Platform.OS === "android" && !inFlow ? androidBoundsStyle : undefined}
      onLayout={props.onLayout}
    >
      {bar}
      <Animated.View
        pointerEvents={props.collapsed ? "none" : "box-none"}
        // Clips the card as it slides away, with room left for its shadow.
        className={
          inFlow ? undefined : "absolute -inset-x-4 -bottom-3 justify-end overflow-hidden px-4 pb-3"
        }
        style={inFlow ? undefined : overlayHeightStyle}
      >
        {card}
      </Animated.View>
    </Animated.View>
  );
}
