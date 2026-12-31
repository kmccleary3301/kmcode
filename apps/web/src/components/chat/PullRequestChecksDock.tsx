import { secondTick } from "@t3tools/client-runtime/clock";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type {
  EnvironmentId,
  PullRequestCheckStatus,
  PullRequestDetail,
  PullRequestRef,
  PullRequestState,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { ChevronDownIcon, ExpandIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState, useSyncExternalStore } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useChangedSinceMount } from "~/lib/motion";
import {
  usePullRequestActionRunner,
  usePullRequestDefaultMergeMethodResolver,
} from "../pullRequest/usePullRequestActions";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";

import {
  allowedPullRequestMergeMethods,
  buildFixFindingsHandoff,
  readableFailure,
  resolvePullRequestMergeMethod,
  resolveThreadPanelPullRequestAction,
} from "../pullRequest/pullRequestDetail.logic";
import { PullRequestMergeConfirmDialog } from "../pullRequest/PullRequestMergeConfirmDialog";
import { PullRequestTraceDialog } from "../pullRequest/PullRequestTraceDialog";
import {
  PullRequestCheckStatusIcon,
  pullRequestChecksState,
  pullRequestCheckStatusLabel,
  resolvePullRequestState,
  summarizePullRequestChecks,
} from "../pullRequest/pullRequestPresentation";
import { useThreadPullRequestDetail } from "../pullRequest/useThreadPullRequestDetail";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ComposerBanner } from "./ComposerBanner";
import { GlyphSwap } from "./GlyphSwap";
import {
  buildChecksWaterfall,
  checksDockHeadline,
  failedChecksOf,
} from "./pullRequestChecksDock.logic";

const never = () => () => {};
const SCALE_TRANSITION =
  "transition-[left,width] duration-1000 ease-linear motion-reduce:transition-none";
const BAR_TONE: Record<PullRequestCheckStatus, string> = {
  pending: "bg-sky-500/80",
  "action-required": "bg-amber-500/70",
  success: "bg-emerald-500/70",
  failure: "bg-destructive/80",
  cancelled: "bg-destructive/50",
  skipped: "bg-muted-foreground/30",
  neutral: "bg-muted-foreground/30",
};

export function PullRequestChecksDock({
  environmentId,
  threadRef,
  project,
  reference,
  number,
  fallbackState,
  onFix,
}: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  project: EnvironmentProject | null;
  reference: Pick<PullRequestRef, "host" | "repository" | "number"> | null;
  number: number;
  fallbackState: PullRequestState | undefined;
  onFix: (prompt: string) => Promise<unknown>;
}) {
  const {
    reference: resolvedReference,
    detail,
    refresh,
  } = useThreadPullRequestDetail({
    environmentId,
    project,
    reference,
    number,
    fallbackState,
  });
  if (
    resolvedReference === null ||
    detail === null ||
    detail.state === "closed" ||
    (detail.state === "open" && detail.checks.length === 0)
  )
    return null;

  return (
    <PullRequestChecksDockContent
      threadRef={threadRef}
      reference={resolvedReference}
      detail={detail}
      refresh={refresh}
      onFix={onFix}
    />
  );
}

export function PullRequestChecksDockContent({
  threadRef,
  reference: resolvedReference,
  detail,
  refresh,
  onFix,
}: {
  threadRef: ScopedThreadRef;
  reference: PullRequestRef;
  detail: PullRequestDetail;
  refresh: () => void;
  onFix: (prompt: string) => Promise<unknown>;
}) {
  const { environmentId } = threadRef;
  const gt = useGT();
  const messages = useMessages();
  const bodyId = useId();
  const openLink = useOpenLink(threadRef);
  const terminology = sourceControlClients.get(detail.provider).changeRequest;
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    resolvedReference.projectId,
  );
  const { actionPending, perform } = usePullRequestActionRunner({
    environmentId,
    reference: resolvedReference,
    headSha: detail.headSha,
    terminology,
    onSuccess: refresh,
    onFailure: refresh,
  });

  const [expanded, setExpanded] = useState(false);
  const [confirmingMerge, setConfirmingMerge] = useState(false);
  const [fixRequestedFor, setFixRequestedFor] = useState<string | null>(null);
  const [traceDialogKey, setTraceDialogKey] = useState<string | null>(null);
  const [traceIntentKey, setTraceIntentKey] = useState<string | null>(null);
  const { checks } = detail;
  const failed = failedChecksOf(checks);
  const failedKey = failed
    .map((check) => `${check.name}\u0000${check.completedAt ?? ""}`)
    .join("\n");
  const fixing = failed.length > 0 && fixRequestedFor === failedKey;
  const checksState = pullRequestChecksState(checks);
  const rowAction = resolveThreadPanelPullRequestAction(detail);
  const live = expanded && checks.some((check) => check.status === "pending");
  const nowMs = useSyncExternalStore(
    live ? secondTick.subscribe : never,
    secondTick.getSnapshot,
    secondTick.getSnapshot,
  );
  const traceReferenceKey = JSON.stringify([
    environmentId,
    resolvedReference.projectId,
    resolvedReference.host ?? "",
    resolvedReference.repository,
    resolvedReference.number,
  ]);
  const traceDialogOpen = traceDialogKey === traceReferenceKey;
  const tracePrefetch = traceIntentKey === traceReferenceKey;
  const warmTrace = () => setTraceIntentKey(traceReferenceKey);
  const coolTrace = () => setTraceIntentKey(null);

  const headline = checksDockHeadline(checks);
  const label = actionPending
    ? gt`Merging`
    : detail.state === "merged"
      ? gt`Merged into ${detail.baseBranch}`
      : fixing
        ? failed.length === 1 && failed[0] !== undefined
          ? gt`Fixing ${{ name: failed[0].name }}`
          : gt`Fixing ${{ count: failed.length }} checks`
        : headline.kind === "failing"
          ? failed.length === 1 && failed[0] !== undefined
            ? gt`${{ name: failed[0].name }} failed`
            : gt`${{ count: failed.length }} checks failed`
          : headline.kind === "pending"
            ? gt`Checks ${{ settled: headline.settled }}/${{ total: headline.total }}`
            : summarizePullRequestChecks(checks, messages);
  const labelChanged = useChangedSinceMount(label);

  const statePresentation = resolvePullRequestState(
    { state: detail.state, isDraft: detail.isDraft },
    messages,
  );
  const mergeMethod = resolvePullRequestMergeMethod(
    allowedPullRequestMergeMethods(detail),
    null,
    resolveProjectDefaultMergeMethod(),
    lastSelectedMergeMethod,
  );
  const waterfall = buildChecksWaterfall(checks, nowMs);
  const renderedChecks =
    waterfall?.rows ?? checks.map((check) => ({ check, bar: null, durationMs: null }));
  const glyph =
    actionPending || fixing
      ? "busy"
      : detail.state === "merged"
        ? "merged"
        : checksState === "failing"
          ? "failure"
          : checksState === "pending"
            ? "pending"
            : checksState === "passing"
              ? "success"
              : "idle";

  const startFix = async () => {
    setFixRequestedFor(failedKey);
    const { prompt } = buildFixFindingsHandoff({
      number: detail.number,
      title: detail.title,
      url: detail.url,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      state: detail.state,
      isDraft: detail.isDraft,
      reviewThreads: [],
      comments: [],
      checks,
      commentsTruncated: false,
      inThisThread: true,
    });
    try {
      await onFix(prompt);
    } catch (failure) {
      setFixRequestedFor(null);
      toastManager.add({
        type: "error",
        title: gt`Could not ask the agent to fix the checks`,
        description: readableFailure(failure, gt`Try again once the thread is connected.`),
      });
    }
  };

  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root
        role="region"
        aria-label={gt`Pull request #${detail.number} checks`}
        className="relative z-0"
      >
        <ComposerBanner.Row>
          <ComposerBanner.Icon className="[&_svg]:size-3.5">
            <GlyphSwap
              state={glyph}
              render={(state) =>
                state === "busy" ? (
                  <Spinner size="sm" tone="muted" />
                ) : state === "merged" ? (
                  <statePresentation.Icon
                    className={cn("size-3.5", statePresentation.toneClassName)}
                  />
                ) : state === "failure" || state === "pending" || state === "success" ? (
                  <PullRequestCheckStatusIcon status={state} />
                ) : (
                  <statePresentation.Icon
                    className={cn("size-3.5", statePresentation.toneClassName)}
                  />
                )
              }
            />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>
            <button
              type="button"
              onPointerDown={(event) => event.preventDefault()}
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-start focus-visible:outline-2 focus-visible:outline-ring"
              aria-controls={bodyId}
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              <span className="shrink-0 text-muted-foreground tabular-nums">#{detail.number}</span>
              <span
                key={label}
                className={cn(
                  "min-w-0 truncate text-foreground/85",
                  labelChanged && "motion-swap-text",
                )}
              >
                {label}
              </span>
            </button>
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            {expanded && waterfall !== null ? (
              <span className="text-muted-foreground tabular-nums">
                {formatDuration(waterfall.spanMs)}
              </span>
            ) : null}
            <SharedTooltipTrigger
              label={gt`Open CI trace`}
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Open CI trace`}
                  onPointerEnter={warmTrace}
                  onPointerLeave={coolTrace}
                  onFocus={warmTrace}
                  onBlur={coolTrace}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => setTraceDialogKey(traceReferenceKey)}
                />
              }
            >
              <ExpandIcon aria-hidden className="size-3.5" />
            </SharedTooltipTrigger>
            {rowAction === "fix" && !fixing ? (
              <Button
                size="xs-pill"
                variant="destructive-outline"
                disabled={actionPending}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => void startFix()}
              >
                <T>Fix</T>
              </Button>
            ) : rowAction === "merge" && !actionPending ? (
              <Button
                size="xs-pill"
                variant="outline"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => setConfirmingMerge(true)}
              >
                <T>Merge</T>
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={expanded ? gt`Collapse checks` : gt`Expand checks`}
              aria-expanded={expanded}
              aria-controls={bodyId}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => setExpanded((value) => !value)}
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("motion-chevron size-3.5", !expanded && "rotate-180")}
              />
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
        <div
          id={bodyId}
          inert={!expanded}
          className={cn(
            "grid transition-[grid-template-rows] duration-(--motion-duration) ease-(--ease-disclosure)",
            expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <div
              className={cn(
                "transition-opacity duration-(--motion-duration) ease-(--ease-disclosure)",
                expanded ? "opacity-100 delay-80" : "opacity-0",
              )}
            >
              <ComposerBanner.Scroll className="max-h-48">
                <ComposerBanner.Children render={<ul />}>
                  {renderedChecks.map(({ check, bar, durationMs }, index) => (
                    /* oxlint-disable react/no-array-index-key -- Check names can repeat; rows have no local state. */ <ComposerBanner.Row
                      render={<li />}
                      key={`${index}:${check.name}`}
                    >
                      <ComposerBanner.Icon className="[&_svg]:size-3">
                        <PullRequestCheckStatusIcon status={check.status} />
                      </ComposerBanner.Icon>
                      <ComposerBanner.Content className="gap-2">
                        <SharedTooltipTrigger
                          label={check.description ?? check.name}
                          disabled={check.url === null}
                          render={
                            <button
                              type="button"
                              disabled={check.url === null}
                              onClick={() => {
                                if (check.url === null) return;
                                void openLink(check.url).catch((error: unknown) => {
                                  console.error(error);
                                  toastManager.add({
                                    type: "error",
                                    title: gt`Unable to open check details`,
                                  });
                                });
                              }}
                              className={cn(
                                "min-w-0 truncate text-start enabled:hover:underline",
                                waterfall === null ? "flex-1" : "w-36 max-w-[40%] shrink-0",
                              )}
                            />
                          }
                        >
                          {check.name}
                        </SharedTooltipTrigger>
                        {waterfall === null ? null : (
                          <span className="relative h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-muted-foreground/10">
                            {bar === null ? null : (
                              <span
                                aria-hidden
                                className={cn(
                                  "absolute inset-y-0 rounded-full",
                                  BAR_TONE[check.status],
                                  live && SCALE_TRANSITION,
                                )}
                                style={{
                                  left: `${bar.offset * 100}%`,
                                  width: `max(${bar.width * 100}%, 0.25rem)`,
                                }}
                              />
                            )}
                          </span>
                        )}
                      </ComposerBanner.Content>
                      <ComposerBanner.Actions className="min-w-12 text-muted-foreground tabular-nums">
                        {durationMs !== null
                          ? formatDuration(durationMs)
                          : check.status === "pending" && waterfall !== null
                            ? gt`Queued`
                            : pullRequestCheckStatusLabel(check, messages)}
                      </ComposerBanner.Actions>
                    </ComposerBanner.Row>
                  ))}
                </ComposerBanner.Children>
              </ComposerBanner.Scroll>
            </div>
          </div>
        </div>
      </ComposerBanner.Root>
      {rowAction === "merge" ? (
        <PullRequestMergeConfirmDialog
          open={confirmingMerge}
          onOpenChange={setConfirmingMerge}
          number={detail.number}
          method={mergeMethod}
          pending={actionPending}
          onConfirm={() => void perform("merge", mergeMethod)}
        />
      ) : null}
      <PullRequestTraceDialog
        open={traceDialogOpen}
        prefetch={tracePrefetch}
        onOpenChange={(open) => setTraceDialogKey(open ? traceReferenceKey : null)}
        environmentId={environmentId}
        reference={resolvedReference}
        threadRef={threadRef}
        headSha={detail.headSha ?? null}
        baseBranch={detail.baseBranch ?? null}
        checks={detail.checks}
      />
    </ComposerBanner.Attachment>
  );
}
