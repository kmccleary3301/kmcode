import * as DateTime from "effect/DateTime";
import { useTurnItemDetail } from "../../state/queries";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { keyboardPageChange } from "../layout/workspace/page-input";
import { CLOCK_IN, MotionSwap, useMobileMotion } from "../../components/ui/Motion";
import { MOBILE_TRANSITION } from "../../lib/easing";
import Animated from "react-native-reanimated";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import { subagentCardElapsed } from "./subagent-card-presentation";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  shouldShowInstanceBadge,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import { formatSubagentEffort } from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { useState, type ComponentProps, type ReactNode } from "react";
import { I18nManager, Platform, StyleSheet, useWindowDimensions, View } from "react-native";

import { EdgeFadeScroll } from "../../components/ui/EdgeFadeScroll";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ProviderIcon, ProviderInstanceIcon } from "../../components/ProviderIcon";
import { cn } from "../../lib/cn";
import { useEnvironmentServerConfig, useProject, useQuietThreadShell } from "../../state/entities";
import { SUBAGENT_TONE_TEXT_CLASS, SubagentStatusDot, AgentGlyph } from "./SubagentStatusDot";
import {
  agentClock,
  agentDetailLines,
  agentStateLabel,
  resolveSubagentRowPresentation,
  type MinimalAgentState,
} from "./threadAgentsPresentation";
import { InkPressable, RowPressable } from "../../components/ui/RowPressable";
import { useMessageTimeFormatter } from "./useMessageTimeFormatter";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { TranscriptBody } from "./work-log-layout";

const NO_THREAD = Atom.make(null);

type SubagentRowSubagent = Pick<
  OrchestrationV2Subagent,
  | "threadId"
  | "childThreadId"
  | "model"
  | "modelSelection"
  | "providerInstanceId"
  | "title"
  | "prompt"
  | "status"
  | "progress"
  | "result"
  | "remoteChild"
> & {
  readonly driver?: OrchestrationV2Subagent["driver"] | undefined;
};

export function SubagentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: SubagentRowSubagent;
  readonly elapsed: ReactNode;
  /** The task runs in a linked environment this app is connected to. */
  readonly canOpenRemote?: boolean;
}) {
  const messages = useMessages();
  const presentation = resolveSubagentRowPresentation(
    props.subagent,
    props.canOpenRemote,
    messages,
  );
  const detail = presentation.detail;
  return (
    <View className="flex-row gap-3">
      <View className="h-5 justify-center">
        <SubagentStatusDot tone={presentation.tone} />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <View className="min-h-5 flex-row items-center gap-2">
          <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
            <Text
              numberOfLines={1}
              className="min-w-0 shrink font-t3-medium text-sm text-foreground"
            >
              {presentation.title}
            </Text>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no"
              className="shrink-0 text-xs text-foreground-muted"
            >
              ·
            </Text>
            <Text
              className={cn(
                "shrink-0 text-xs font-t3-medium",
                SUBAGENT_TONE_TEXT_CLASS[presentation.tone],
              )}
            >
              {presentation.statusLabel}
            </Text>
            {presentation.runsOn !== null ? (
              <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
                <T>
                  on <Var>{presentation.runsOn}</Var>
                </T>
              </Text>
            ) : null}
          </View>
          {props.elapsed}
          {presentation.canOpenThread ? (
            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-subtle" />
          ) : null}
        </View>
        <SubagentMetadata environmentId={props.environmentId} subagent={props.subagent} />
        {detail ? (
          <Text
            numberOfLines={3}
            className={cn(
              "text-xs text-foreground-muted",
              presentation.tone === "failed" && SUBAGENT_TONE_TEXT_CLASS.failed,
            )}
          >
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function SubagentMetadata(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: SubagentRowSubagent;
}) {
  return (
    <View className="min-w-0 flex-row items-center gap-1.5">
      <SubagentMetadataSegments {...props} />
    </View>
  );
}

export interface SubagentProviderLookup {
  readonly byInstanceId: ReadonlyMap<
    ProviderInstanceId,
    {
      readonly provider: ReturnType<typeof normalizeServerProviders>[number];
      readonly showBadge: boolean;
    }
  >;
}

function normalizeServerProviders(config: ServerConfig | null | undefined) {
  return (config?.providers ?? []).map((candidate) => {
    const rawConfig = config?.settings.providerInstances[candidate.instanceId]?.config;
    const instanceConfig =
      rawConfig !== null && typeof rawConfig === "object"
        ? (rawConfig as Readonly<Record<string, unknown>>)
        : null;
    const agentId = instanceConfig?.source === "local" ? undefined : instanceConfig?.agentId;
    return {
      ...candidate,
      driverKind: candidate.driver,
      accentColor: normalizeProviderAccentColor(candidate.accentColor),
      acpRegistryAgentId: typeof agentId === "string" ? agentId.trim() || undefined : undefined,
    };
  });
}

/** Precomputes normalized provider entries and instance badge flags once per server config. */
export function buildSubagentProviderLookup(
  config: ServerConfig | null | undefined,
): SubagentProviderLookup {
  const providers = normalizeServerProviders(config);
  const byInstanceId = new Map<
    ProviderInstanceId,
    { readonly provider: (typeof providers)[number]; readonly showBadge: boolean }
  >();
  for (const provider of providers) {
    byInstanceId.set(provider.instanceId, {
      provider,
      showBadge: shouldShowInstanceBadge(provider, providers),
    });
  }
  return { byInstanceId };
}

export function resolveSubagentProviderFromLookup(
  lookup: SubagentProviderLookup,
  subagent: Pick<SubagentRowSubagent, "providerInstanceId" | "remoteChild" | "driver">,
) {
  const entry = lookup.byInstanceId.get(subagent.providerInstanceId);
  return {
    provider: entry?.provider,
    showBadge: entry?.showBadge ?? false,
    driver:
      entry?.provider.driver ?? (subagent.remoteChild === undefined ? subagent.driver : undefined),
  };
}

/**
 * The provider instance a subagent runs on. A task in a linked environment runs a provider
 * instance of that environment, and its own driver is only a "remote" label.
 */
export function useSubagentProvider(
  environmentId: EnvironmentId,
  subagent: Pick<SubagentRowSubagent, "providerInstanceId" | "remoteChild" | "driver">,
) {
  const config = useEnvironmentServerConfig(subagent.remoteChild?.environmentId ?? environmentId);
  const providers = normalizeServerProviders(config);
  const provider = providers.find(
    (candidate) => candidate.instanceId === subagent.providerInstanceId,
  );
  return {
    provider,
    showBadge: provider !== undefined && shouldShowInstanceBadge(provider, providers),
    driver: provider?.driver ?? (subagent.remoteChild === undefined ? subagent.driver : undefined),
  };
}

export type SubagentProvider = ReturnType<typeof useSubagentProvider>;

export function SubagentProviderMark(props: {
  readonly provider: SubagentProvider;
  readonly size: number;
}) {
  const { provider, showBadge, driver } = props.provider;
  return showBadge && provider ? (
    <ProviderInstanceIcon
      provider={provider.driver}
      iconUrl={provider.iconUrl}
      size={props.size}
      displayName={resolveProviderInstanceDisplayName(provider)}
      accentColor={provider.accentColor}
      showBadge
    />
  ) : driver === undefined ? (
    <SymbolView name="robot" size={props.size - 1} tintColorClassName="accent-icon-muted" />
  ) : (
    <ProviderIcon provider={driver} iconUrl={provider?.iconUrl} size={props.size} />
  );
}

/** The provider's icon, then its name and the given labels as one truncating line. */
export function SubagentProviderSegment(props: {
  readonly provider: SubagentProvider;
  readonly labels: ReadonlyArray<string>;
}) {
  const { provider } = props.provider;
  const name = provider ? resolveProviderInstanceDisplayName(provider) : null;
  return (
    <View className="min-w-0 shrink flex-row items-center gap-1.5">
      <SubagentProviderMark provider={props.provider} size={12} />
      <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
        {[...(name === null ? [] : [name]), ...props.labels].join(" · ")}
      </Text>
    </View>
  );
}

export interface HoistedSubagentMetadataContext {
  readonly providerLookup: SubagentProviderLookup;
  readonly parentShell: OrchestrationV2ThreadShell | null;
  readonly childShell: OrchestrationV2ThreadShell | null;
  readonly projectsById: ReadonlyMap<ProjectId, OrchestrationProjectShell>;
}

/** Provider, model and workspace, as segments of a metadata line the caller lays out. */
export function SubagentMetadataSegments(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: SubagentRowSubagent;
  readonly hoisted?: HoistedSubagentMetadataContext;
}) {
  const { hoisted, subagent } = props;
  if (hoisted === undefined) return <SubscribedSubagentMetadataSegments {...props} />;
  const shells = {
    parent: hoisted.parentShell ?? undefined,
    child: hoisted.childShell ?? undefined,
    parentProject: hoisted.parentShell
      ? (hoisted.projectsById.get(hoisted.parentShell.projectId) ?? null)
      : null,
    childProject: hoisted.childShell
      ? (hoisted.projectsById.get(hoisted.childShell.projectId) ?? null)
      : null,
  };
  // A linked environment's task runs a provider of that environment, outside the screen's lookup.
  return subagent.remoteChild === undefined ? (
    <ResolvedSubagentMetadataSegments
      subagent={subagent}
      subagentProvider={resolveSubagentProviderFromLookup(hoisted.providerLookup, subagent)}
      {...shells}
    />
  ) : (
    <RemoteSubagentMetadataSegments
      environmentId={props.environmentId}
      subagent={subagent}
      {...shells}
    />
  );
}

function RemoteSubagentMetadataSegments(
  props: Omit<ComponentProps<typeof ResolvedSubagentMetadataSegments>, "subagentProvider"> & {
    readonly environmentId: EnvironmentId;
  },
) {
  const { environmentId, ...rest } = props;
  return (
    <ResolvedSubagentMetadataSegments
      {...rest}
      subagentProvider={useSubagentProvider(environmentId, props.subagent)}
    />
  );
}

function SubscribedSubagentMetadataSegments(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: SubagentRowSubagent;
}) {
  const { environmentId, subagent } = props;
  const subagentProvider = useSubagentProvider(environmentId, subagent);
  const parent = useQuietThreadShell(scopeThreadRef(environmentId, subagent.threadId))?.source;
  const child = useQuietThreadShell(
    subagent.childThreadId === null ? null : scopeThreadRef(environmentId, subagent.childThreadId),
  )?.source;
  const parentProject = useProject(
    parent ? scopeProjectRef(environmentId, parent.projectId) : null,
  );
  const childProject = useProject(child ? scopeProjectRef(environmentId, child.projectId) : null);
  return (
    <ResolvedSubagentMetadataSegments
      subagent={subagent}
      subagentProvider={subagentProvider}
      parent={parent}
      child={child}
      parentProject={parentProject}
      childProject={childProject}
    />
  );
}

function ResolvedSubagentMetadataSegments(props: {
  readonly subagent: SubagentRowSubagent;
  readonly subagentProvider: SubagentProvider;
  readonly parent: OrchestrationV2ThreadShell | undefined;
  readonly child: OrchestrationV2ThreadShell | undefined;
  readonly parentProject: OrchestrationProjectShell | null;
  readonly childProject: OrchestrationProjectShell | null;
}) {
  const { subagent, subagentProvider, parent, child, parentProject, childProject } = props;
  const messages = useMessages();
  const { provider } = subagentProvider;
  const selection = subagent.modelSelection;
  const { modelLabel, modelSlug, workspace } = resolveSubagentMetadata(
    {
      model: subagent.model,
      modelSelection: selection,
      provider,
      parentThread: parent,
      childThread: child,
      parentProject,
      childProject,
    },
    messages,
  );
  const branchLabel = messages(msg({ context: "field label" })`Branch`);
  const effort = formatSubagentEffort({ modelSlug, modelSelection: selection, provider });
  return (
    <>
      <SubagentProviderSegment
        provider={subagentProvider}
        labels={[modelLabel, ...(effort ? [effort] : [])]}
      />
      {workspace.map(({ label, value }) => (
        // Preserve the label against flattening without making it a separate accessibility stop.
        <View
          key={label}
          collapsable={false}
          accessibilityLabel={`${label}: ${value}`}
          className="min-w-0 shrink flex-row items-center gap-1.5"
        >
          <Text className="text-xs text-foreground-muted">·</Text>
          <SymbolView
            name={label === branchLabel ? "arrow.triangle.branch" : "folder"}
            size={11}
            tintColorClassName="accent-icon-muted"
          />
          <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
            {value}
          </Text>
        </View>
      ))}
    </>
  );
}

export function useMinimalTranscript() {
  const { transcriptStyle } = useAppearancePreferences();
  return Platform.OS === "android" && transcriptStyle === "minimal";
}

export function AgentCaret({ open, side = false }: { open: boolean; side?: boolean }) {
  const { reduced } = useMobileMotion();
  const sign = I18nManager.isRTL ? -1 : 1;
  return (
    <Animated.View
      aria-hidden
      pointerEvents="none"
      style={{
        transform: [{ rotate: `${side ? (open ? 0 : -90 * sign) : open ? 180 : 0}deg` }],
        transitionProperty: "transform",
        transitionDuration: reduced || keyboardPageChange() ? 0 : open ? 240 : 160,
        transitionTimingFunction: MOBILE_TRANSITION.enter,
      }}
    >
      <SymbolView name="chevron.down" size={14} tintColorClassName="accent-icon-muted" />
    </Animated.View>
  );
}

/** Measure the unconstrained body once. Keep it mounted during a reversal. */
type AgentData = SubagentRowSubagent &
  Pick<OrchestrationV2Subagent, "startedAt" | "completedAt" | "executedModel">;

function CompactElapsed({ agent }: { agent: AgentData }) {
  const messages = useMessages();
  const now = useVisibleSecondClock(agent.startedAt !== null && agent.completedAt === null);
  if (!agent.startedAt) return null;
  const elapsed =
    (agent.completedAt ? DateTime.toEpochMillis(agent.completedAt) : now) -
    DateTime.toEpochMillis(agent.startedAt);
  return (
    <Animated.View entering={CLOCK_IN} className="w-[46px]">
      <Text numberOfLines={1} className="text-end text-2xs tabular-nums text-foreground-muted">
        {agentClock(elapsed, messages)}
      </Text>
    </Animated.View>
  );
}

type AgentReturn = Pick<
  OrchestrationV2Subagent,
  "id" | "threadId" | "result" | "executedModel" | "model"
>;

/**
 * An agent's answer for a line that opens to it. A thread carries only the start of a long one, so
 * the rest is read when the line is opened; `ready` says when all of it can show at once.
 */
export function useAgentAnswer(
  environmentId: EnvironmentId,
  agent: AgentReturn | null,
  open: boolean,
) {
  const cut = useAtomValue(
    agent !== null && open
      ? environmentThreadDetails.threadAtom(scopeThreadRef(environmentId, agent.threadId))
      : NO_THREAD,
    (thread) =>
      thread?.projection.visibleTurnItems.findLast(
        ({ item }) =>
          item.type === "subagent" && item.subagentId === agent?.id && item.resultOmitted === true,
      ) ?? null,
  );
  const detail = useTurnItemDetail(cut === null ? null : { environmentId, row: cut });
  const whole = detail.data?.item;
  return {
    answer:
      (whole?.type === "subagent" ? whole.result?.trim() : undefined) || agent?.result?.trim(),
    ready: cut === null || detail.data !== null || detail.error !== null,
  };
}

export function AgentReturnMark(props: {
  readonly environmentId: EnvironmentId;
  readonly agent: Parameters<typeof useSubagentProvider>[1];
}) {
  return (
    <SubagentProviderMark
      provider={useSubagentProvider(props.environmentId, props.agent)}
      size={14}
    />
  );
}

/** When it came back, on what model, and the way to its thread. */
export function AgentReturnFooter(props: {
  readonly at: string;
  readonly agent: AgentReturn;
  readonly onOpen: (() => void) | undefined;
}) {
  const gt = useGT();
  const formatMessageTime = useMessageTimeFormatter();
  const model = props.agent.executedModel ?? props.agent.model;
  return (
    <View className="mt-1 min-h-[32px] flex-row items-center gap-3">
      <Text numberOfLines={1} className="min-w-0 shrink text-xs tabular-nums text-step-detail">
        {[formatMessageTime(props.at), model].filter(Boolean).join(" · ")}
      </Text>
      {props.onOpen ? (
        <InkPressable
          accessibilityRole="link"
          onPress={props.onOpen}
          hitSlop={8}
          contentClassName="min-h-[32px] flex-row items-center gap-1"
        >
          <Text className="text-xs text-foreground-muted">{gt`Open thread`}</Text>
          <SymbolView
            name="arrow.up.right"
            size={13}
            tintColorClassName="accent-foreground-muted"
          />
        </InkPressable>
      ) : null}
    </View>
  );
}

/** At most this many letters fit the two lines above the detail at any width. */
const SHOWN_WHOLE = 56;

function AgentDetail({
  agent: preview,
  state,
  environmentId,
  offline,
  source,
  shown,
}: {
  /** The line above the detail. It can cut a long one short. */
  shown: string | undefined;
  agent: AgentData;
  state: MinimalAgentState;
  environmentId: EnvironmentId;
  offline: boolean;
  source?: OrchestrationV2ProjectedTurnItem | undefined;
}) {
  const load =
    source?.item.type === "subagent" && (source.item.promptOmitted || source.item.resultOmitted);
  const fetched = useTurnItemDetail(load ? { environmentId, row: source } : null);
  const full = fetched.data?.item;
  const agent =
    full?.type === "subagent"
      ? { ...preview, prompt: full.prompt || preview.prompt, result: full.result ?? preview.result }
      : preview;
  const messages = useMessages();
  const gt = useGT();
  const { provider } = useSubagentProvider(environmentId, agent);
  const now = useVisibleSecondClock(state === "working" && agent.startedAt !== null);
  const locale = useFormattingLocale();
  const elapsed =
    state === "working" || agent.completedAt
      ? subagentCardElapsed([agent], now, messages, locale)
      : null;
  const model = agent.executedModel || agent.model || agent.modelSelection?.model;
  const effort = formatSubagentEffort({
    modelSlug: model ?? null,
    modelSelection: agent.modelSelection,
    provider,
  });
  const { fontScale } = useWindowDimensions();
  const lines = agentDetailLines(agent).filter(
    (line) => line.trim() !== shown || line.length > SHOWN_WHOLE,
  );
  const split = lines.length > 1 && lines[0] === agent.prompt && lines.at(-1) === agent.result;
  return (
    <>
      {load && !full ? (
        <Text className="text-xs text-foreground-muted">
          {fetched.error
            ? gt`Couldn't load output: ${{ error: fetched.error }}`
            : gt`Loading output…`}
        </Text>
      ) : null}
      {lines.map((line) => {
        const task = line === agent.prompt;
        const key = task ? "prompt" : line === agent.progress ? "progress" : "result";
        const text = (
          <Text
            key={key}
            selectable
            className={cn(
              "text-xs text-foreground-secondary",
              state === "failed" &&
                line === (agent.result || agent.progress) &&
                "text-danger-foreground",
            )}
          >
            {line}
          </Text>
        );
        if (split && task) {
          return (
            <EdgeFadeScroll key={key} directionalLockEnabled style={{ maxHeight: 112 * fontScale }}>
              {text}
            </EdgeFadeScroll>
          );
        }
        if (split && line === agent.result) {
          return (
            <View
              key={key}
              className="mt-0.5 border-border-subtle pt-2"
              style={{ borderTopWidth: StyleSheet.hairlineWidth }}
            >
              {text}
            </View>
          );
        }
        return text;
      })}
      <Text selectable className="text-2xs text-foreground-muted tabular-nums">
        {[
          agentStateLabel(state, messages),
          provider ? resolveProviderInstanceDisplayName(provider) : agent.driver,
          model,
          effort,
          agent.remoteChild?.label,
          offline && state !== "disconnected" ? gt`Disconnected` : null,
          elapsed,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Text>
    </>
  );
}

export function MinimalAgentRow(props: {
  readonly agent: AgentData;
  readonly environmentId: EnvironmentId;
  readonly state: MinimalAgentState;
  readonly offline: boolean;
  readonly mixed?: boolean;
  readonly sheet?: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onOpen: (() => void) | undefined;
  readonly hint?: string | undefined;
  readonly stop?: ReactNode;
  readonly source?: OrchestrationV2ProjectedTurnItem | undefined;
  readonly parent?: string | undefined;
}) {
  const { agent, environmentId, state, open, onToggle, onOpen, mixed, sheet } = props;
  const { fontScale } = useWindowDimensions();
  const gt = useGT();
  const messages = useMessages();
  const { title, detail } = resolveSubagentRowPresentation(agent, !!onOpen, messages);
  const provider = useSubagentProvider(environmentId, agent);
  const [width, setWidth] = useState(0);
  const status =
    state === "approval" && onOpen ? gt`Open approval` : agentStateLabel(state, messages);
  const model = agent.executedModel || agent.model || agent.modelSelection?.model;
  const meta = model
    ? resolveSubagentMetadata(
        { model, modelSelection: agent.modelSelection, provider: provider.provider },
        messages,
      )
    : null;
  const effort =
    meta &&
    formatSubagentEffort({
      modelSlug: meta.modelSlug,
      modelSelection: agent.modelSelection,
      provider: provider.provider,
    });
  // The sheet has one line for this. The provider's icon or the detail says who hosts the model.
  const metadata = [
    status,
    meta?.modelLabel.slice(meta.modelLabel.lastIndexOf("/") + 1),
    effort,
    agent.remoteChild?.label,
    props.parent,
  ]
    .filter(Boolean)
    .join(" · ");
  const toggleLabel = open ? gt`Hide details for ${{ title }}` : gt`Show details for ${{ title }}`;
  const failed = state === "failed";
  const finished = failed || state === "completed";
  const activity = state === "working" || finished ? detail || status : status;
  const subtitle = sheet ? metadata : activity;
  const inset = mixed ? 55 : 35;
  const showTime =
    (state === "working" || !!agent.completedAt) &&
    fontScale < 1.3 &&
    width - inset - 44 - 48 >= 120 * fontScale;
  const caret = (
    <View className="min-h-[44px] w-[44px] shrink-0 items-center justify-center">
      <AgentCaret open={open} />
    </View>
  );
  // In the transcript every row is one line, so a new step or a failure never moves the rows below.
  const stacked = sheet || fontScale >= 1.3;
  const secondary = cn(
    "text-foreground-muted",
    failed && "text-danger-foreground",
    (state === "approval" || state === "input") && "text-warning-foreground",
  );
  return (
    <View>
      <View className="flex-row items-center">
        <View className="flex-1 flex-row" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          <RowPressable
            accessibilityRole={onOpen ? "link" : "button"}
            accessibilityState={onOpen ? undefined : { expanded: open }}
            accessibilityLabel={[
              title,
              status,
              detail === title ? null : detail,
              agent.remoteChild?.label,
            ]
              .filter(Boolean)
              .join(", ")}
            accessibilityHint={onOpen ? props.hint : toggleLabel}
            onPress={onOpen ?? onToggle}
            interactionClassName="bg-foreground/5"
            className="min-h-[44px] flex-1 flex-row items-center"
            style={{ paddingStart: 11 }}
          >
            <View className={cn("me-[8px]", stacked && "self-start mt-3")}>
              <AgentGlyph state={state} />
            </View>
            {mixed ? (
              <View className="me-[6px]">
                <SubagentProviderMark provider={provider} size={14} />
              </View>
            ) : null}
            <View className="min-w-0 flex-1 py-[10px]">
              <View className="flex-row items-center">
                <View className="flex-1 flex-row items-center">
                  <Text
                    numberOfLines={fontScale >= 1.3 ? 2 : 1}
                    className="shrink-0 font-t3-medium text-sm"
                    style={{
                      includeFontPadding: false,
                      maxWidth: !stacked && subtitle && subtitle !== title ? "62%" : "100%",
                    }}
                  >
                    {title}
                  </Text>
                  {!stacked && subtitle && subtitle !== title ? (
                    <MotionSwap value={subtitle} style={{ marginStart: 6, minWidth: 0, flex: 1 }}>
                      {(text) => (
                        <Text
                          numberOfLines={1}
                          style={{ includeFontPadding: false }}
                          className={cn("text-sm", secondary)}
                        >
                          {text}
                        </Text>
                      )}
                    </MotionSwap>
                  ) : null}
                </View>
                {showTime ? <CompactElapsed agent={agent} /> : null}
              </View>
              {stacked && subtitle ? (
                <Text
                  numberOfLines={fontScale >= 2 ? undefined : sheet && fontScale < 1.3 ? 1 : 2}
                  className={cn("text-xs", sheet ? "text-foreground-muted" : secondary)}
                >
                  {subtitle}
                </Text>
              ) : null}
              {sheet && detail && !open ? (
                <Text
                  numberOfLines={2}
                  className={cn("mt-0.5 text-xs text-foreground-secondary", secondary)}
                >
                  {detail}
                </Text>
              ) : null}
            </View>
            {!onOpen ? caret : null}
          </RowPressable>
          {onOpen ? (
            <RowPressable
              accessibilityRole="button"
              accessibilityLabel={toggleLabel}
              accessibilityState={{ expanded: open }}
              onPress={onToggle}
              interactionClassName="bg-foreground/5"
              className="justify-center"
            >
              {caret}
            </RowPressable>
          ) : null}
        </View>
        {props.stop}
      </View>
      <TranscriptBody open={open}>
        <View className="gap-[6px] pe-[12px] pb-[12px]" style={{ paddingStart: inset }}>
          <AgentDetail
            agent={agent}
            environmentId={environmentId}
            state={state}
            offline={props.offline}
            source={props.source}
            shown={sheet ? undefined : activity}
          />
        </View>
      </TranscriptBody>
    </View>
  );
}
