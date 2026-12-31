import { msg, part as gtPart, plural, T, useGT, useMessages } from "gt-react";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { readIrcNotice } from "@t3tools/shared/toolActivity";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { useId, type ReactNode } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CopyIcon,
  MessagesSquareIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useCopyToClipboard, type ClipboardTarget } from "~/hooks/useCopyToClipboard";
import { formatShortTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import ChatMarkdown from "../ChatMarkdown";
import { FoldedMessageCard, foldedMessageSummary } from "./FoldedMessageCard";
import { ActivityDisclosurePanel } from "./ActivityDisclosure";

type NativeNoticeItem = Extract<
  OrchestrationV2TurnItem,
  { type: "system_notice" | "notification" }
>;

// Older native notices carry structured metadata which is absent on v2 notifications.
const hasJob = Schema.is(
  Schema.Struct({
    jobCompletion: Schema.Struct({
      jobId: Schema.String,
      type: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
      agentId: Schema.optional(Schema.String),
      label: Schema.optional(Schema.String),
      durationMs: Schema.optional(
        Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
      ),
    }),
  }),
);
const NATIVE_NOTICE_CLIPBOARD_TARGET = {
  target: "native message",
  unavailableMessage: msg`Clipboard API is unavailable while copying a native message.`,
  failureMessage: msg`Failed to copy a native message to the clipboard.`,
} satisfies ClipboardTarget;

const NOTICE_CONTROL_CLASS_NAME =
  "inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-accent/40 hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

export function NativeNotice({
  item,
  timestampFormat,
  expanded,
  onExpandedChange,
  repeat,
  action,
  fullDetail,
}: {
  readonly item: NativeNoticeItem;
  readonly timestampFormat: TimestampFormat;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly repeat?:
    | {
        readonly count: number;
        readonly firstUpdatedAt: NativeNoticeItem["updatedAt"];
        readonly lastUpdatedAt: NativeNoticeItem["updatedAt"];
      }
    | undefined;
  readonly action?: ReactNode;
  readonly fullDetail?: ReactNode;
}) {
  const bodyId = `native-notice-${useId()}`;
  const gt = useGT();
  const m = useMessages();
  const irc = item.type === "system_notice" ? readIrcNotice(item) : null;
  const job =
    !irc && item.type === "system_notice" && hasJob(item) ? item.jobCompletion : undefined;
  const command = item.type === "notification" && item.source.kind === "command";
  const level =
    item.type === "system_notice"
      ? (item.level ?? "warning")
      : item.outcome === "failed"
        ? "error"
        : "info";
  const levelLabel = level === "info" ? gt`Info` : level === "warning" ? gt`Warning` : gt`Error`;
  const title = item.title?.trim();
  const message = item.type === "notification" ? item.summary : item.message;
  const details = item.type === "notification" ? item.detail?.trim() : message;
  const jobType = job?.type?.trim() || gt`job`;
  const successful = job?.status?.toLowerCase() === "completed";
  const expandable = job
    ? Boolean(job.agentId || job.label || successful)
    : Boolean(details || fullDetail);
  const accessibilityLabel =
    job || command
      ? gt`Background job completed`
      : item.type === "notification"
        ? item.summary
        : title
          ? gt`${{ level: levelLabel }} native diagnostic from ${{ title }}`
          : gt`${{ level: levelLabel }} native diagnostic`;
  const copyText = () => {
    if (job)
      return [
        gt`Background job completed`,
        gt`Type: ${{ jobType }}`,
        gt`ID: ${{ id: job.jobId }}`,
        job.agentId && gt`Agent ID: ${{ id: job.agentId }}`,
        job.label && gt`Label: ${{ label: job.label }}`,
        job.status && gt`Status: ${{ status: job.status }}`,
        job.durationMs !== undefined && gt`Duration: ${{ duration: job.durationMs }}ms`,
      ]
        .filter(Boolean)
        .join("\n");
    return item.type === "notification" && details ? `${message}\n\n${details}` : message;
  };
  const timestamp = DateTime.formatIso(item.updatedAt);
  const visibleTimestamp = formatShortTimestamp(timestamp, timestampFormat);
  let repeatTimestampRange: string | null = null;
  let repeatTimestampTitle: string | undefined;
  if (repeat !== undefined) {
    const firstTimestamp = DateTime.formatIso(repeat.firstUpdatedAt);
    const lastTimestamp = DateTime.formatIso(repeat.lastUpdatedAt);
    if (firstTimestamp !== lastTimestamp) {
      const firstVisibleTimestamp = formatShortTimestamp(firstTimestamp, timestampFormat);
      const lastVisibleTimestamp = formatShortTimestamp(lastTimestamp, timestampFormat);
      if (firstVisibleTimestamp !== "" && lastVisibleTimestamp !== "") {
        repeatTimestampRange = `${firstVisibleTimestamp}–${lastVisibleTimestamp}`;
        repeatTimestampTitle = `${firstTimestamp} – ${lastTimestamp}`;
      }
    }
  }
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: NATIVE_NOTICE_CLIPBOARD_TARGET,
    timeout: 1500,
  });

  if (irc) {
    const label = irc.to
      ? gt`IRC message from ${{ from: irc.from }} to ${{ to: irc.to }}`
      : gt`Message from ${{ from: irc.from }}`;
    const copy = irc.to
      ? [gt`From: ${{ from: irc.from }}`, gt`To: ${{ to: irc.to }}`, "", irc.body].join("\n")
      : irc.body;
    return (
      <article
        role="group"
        aria-label={label}
        data-native-notice="irc"
        data-v2-item-type={item.type}
        className="flex min-w-0 justify-end"
      >
        <FoldedMessageCard
          icon={MessagesSquareIcon}
          label={irc.from}
          summary={foldedMessageSummary(irc.body)}
          time={
            <>
              {repeat ? <span className="me-1">×{repeat.count}</span> : null}
              <time dateTime={timestamp} aria-label={repeatTimestampTitle}>
                {repeatTimestampRange ?? visibleTimestamp}
              </time>
            </>
          }
          disclosureKey={`irc:${item.id}`}
          expanded={expanded}
          onToggle={() => onExpandedChange(!expanded)}
          footer={
            <>
              {irc.to ? (
                <span className="me-auto truncate">{gt`To: ${{ to: irc.to }}`}</span>
              ) : null}
              <button
                type="button"
                className={NOTICE_CONTROL_CLASS_NAME}
                aria-label={gt`Copy IRC message`}
                onClick={() => copyToClipboard(copy, undefined)}
              >
                {isCopied ? (
                  <CheckIcon aria-hidden className="size-3" />
                ) : (
                  <CopyIcon aria-hidden className="size-3" />
                )}
              </button>
            </>
          }
        >
          <ChatMarkdown text={irc.body} cwd={undefined} parseRawHtml={false} />
        </FoldedMessageCard>
      </article>
    );
  }

  return (
    <article
      role="group"
      aria-label={accessibilityLabel}
      data-native-notice={job || command ? "job" : item.type}
      data-v2-item-type={item.type}
      className="group/notice min-w-0 max-w-full"
    >
      <header className="flex min-w-0 items-center gap-2">
        <span
          className="step-glyph flex size-4 shrink-0 items-center justify-center"
          aria-hidden="true"
        >
          {job || command ? (
            <CheckIcon className="size-3.5" />
          ) : level === "warning" ? (
            <TriangleAlertIcon className="size-3.5" />
          ) : (
            <CircleAlertIcon className="size-3.5" />
          )}
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {job ? (
            <>
              <span className="truncate">
                <T>Background job completed</T>
              </span>
              <span data-native-job-type>{jobType}</span>
              <code data-native-job-id className="truncate">
                {job.jobId}
              </code>
              {!successful && job.status ? <span data-native-job-status>{job.status}</span> : null}
              {job.durationMs !== undefined && job.durationMs >= 1000 ? (
                <span>({formatDuration(job.durationMs, m)})</span>
              ) : null}
            </>
          ) : (
            <>
              {title && title !== message ? (
                <span className="max-w-1/3 truncate font-medium">{title}</span>
              ) : null}
              <span className="truncate">{message}</span>
            </>
          )}
        </div>
        {repeat !== undefined ? (
          <span
            aria-label={gt`${plural(
              { count: repeat.count },
              {
                one: gtPart`${{ count: repeat.count }} identical notice`,
                other: gtPart`${{ count: repeat.count }} identical notices`,
              },
            )}`}
            className="shrink-0 rounded bg-muted/40 px-1 text-2xs font-medium tabular-nums text-muted-foreground"
          >
            ×{repeat.count}
          </span>
        ) : null}
        {repeatTimestampRange !== null && repeatTimestampTitle !== undefined ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  tabIndex={0}
                  className="shrink-0 rounded text-2xs tabular-nums text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
            >
              {repeatTimestampRange}
            </TooltipTrigger>
            <TooltipPopup>{repeatTimestampTitle}</TooltipPopup>
          </Tooltip>
        ) : null}

        {visibleTimestamp ? (
          <time dateTime={timestamp} className="sr-only">
            {visibleTimestamp}
          </time>
        ) : null}

        <div className="flex shrink-0 items-center">
          {expandable ? (
            <button
              type="button"
              className={NOTICE_CONTROL_CLASS_NAME}
              aria-expanded={expanded}
              aria-controls={bodyId}
              aria-label={
                job || command
                  ? expanded
                    ? gt`Hide background job details`
                    : gt`Show background job details`
                  : expanded
                    ? gt`Collapse native diagnostic`
                    : gt`Expand native diagnostic`
              }
              onClick={() => onExpandedChange(!expanded)}
            >
              <ChevronDownIcon
                aria-hidden
                className={`motion-chevron size-3 ${expanded ? "" : "-rotate-90"}`}
              />
            </button>
          ) : null}
          <button
            type="button"
            className={`${NOTICE_CONTROL_CLASS_NAME} pointer-fine:opacity-0 group-hover/notice:opacity-100 focus-visible:opacity-100`}
            aria-label={
              job || command ? gt`Copy background job details` : gt`Copy full native diagnostic`
            }
            onClick={() => copyToClipboard(copyText(), undefined)}
          >
            {isCopied ? (
              <CheckIcon aria-hidden className="size-3" />
            ) : (
              <CopyIcon aria-hidden className="size-3" />
            )}
          </button>
        </div>
      </header>
      {expandable ? (
        <ActivityDisclosurePanel open={expanded} id={bodyId}>
          <div className="ms-6 whitespace-pre-wrap wrap-anywhere select-text">
            {job ? (
              <>
                {job.agentId ? (
                  <div data-native-job-agent-id>
                    <T>Agent ID:</T> <code>{job.agentId}</code>
                  </div>
                ) : null}
                {job.label ? (
                  <div data-native-job-label>
                    <T>Label:</T> {job.label}
                  </div>
                ) : null}
                {successful ? (
                  <div data-native-job-terminal-status>
                    <T>Result status:</T> {job.status}
                  </div>
                ) : null}
              </>
            ) : (
              (fullDetail ?? details)
            )}
          </div>
        </ActivityDisclosurePanel>
      ) : null}
      {action !== undefined ? <div className="ms-6 flex">{action}</div> : null}
    </article>
  );
}
