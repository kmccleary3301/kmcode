import { msg, part as gtPart, plural, T, useGT } from "gt-react";
import * as DateTime from "effect/DateTime";
import { useId, type ReactNode } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CopyIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useCopyToClipboard, type ClipboardTarget } from "~/hooks/useCopyToClipboard";
import { formatShortTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useSmoothHeight } from "~/lib/motion";

type NativeNoticeItem = Extract<OrchestrationV2TurnItem, { type: "system_notice" }>;
type NativeNoticeLevel = NonNullable<NativeNoticeItem["level"]>;

const NATIVE_NOTICE_PREVIEW_LENGTH = 600;
const NATIVE_NOTICE_CLIPBOARD_TARGET = {
  target: "native message",
  unavailableMessage: msg`Clipboard API is unavailable while copying a native message.`,
  failureMessage: msg`Failed to copy a native message to the clipboard.`,
} satisfies ClipboardTarget;

const NOTICE_CONTROL_CLASS_NAME =
  "inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded px-1.5 text-2xs font-medium text-muted-foreground outline-none hover:bg-accent/40 hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

function boundedPreview(message: string): string {
  let end = NATIVE_NOTICE_PREVIEW_LENGTH;
  const last = message.charCodeAt(end - 1);
  const next = message.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
  return `${message.slice(0, end).trimEnd()}…`;
}

export function NativeNotice({
  item,
  timestampFormat,
  expanded,
  onExpandedChange,
  repeat,
  action,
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
}) {
  const bodyId = `native-notice-${useId()}`;
  const gt = useGT();
  // Expanding a long notice swaps preview for full text; the height glides between them.
  const { outerRef: longBodyRef, contentRef: longBodyContentRef } = useSmoothHeight<
    HTMLDivElement,
    HTMLParagraphElement
  >(false);
  const level: NativeNoticeLevel = item.level ?? "warning";
  const levelLabel = level === "info" ? gt`Info` : level === "warning" ? gt`Warning` : gt`Error`;
  const hasLongBody = item.message.length > NATIVE_NOTICE_PREVIEW_LENGTH;
  const itemTitle = item.title?.trim() || null;
  const accessibilityLabel =
    itemTitle === null
      ? gt`${{ level: levelLabel }} native diagnostic`
      : gt`${{ level: levelLabel }} native diagnostic from ${{ title: itemTitle }}`;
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

  return (
    <article
      role="group"
      aria-label={accessibilityLabel}
      className={
        level === "error"
          ? "min-w-0 max-w-full rounded-md border border-border/40 bg-muted/20 px-3 py-1.5"
          : "min-w-0 max-w-full px-3 py-1.5"
      }
    >
      <header className="flex min-w-0 items-center gap-2 text-xs">
        {/* Consistent left gutter glyph per Rule 8 */}
        <span className="w-3.5 shrink-0 flex items-center justify-center" aria-hidden="true">
          {level === "warning" ? (
            <TriangleAlertIcon className="size-3 text-muted-foreground" />
          ) : (
            <CircleAlertIcon className="size-3 text-muted-foreground" />
          )}
        </span>

        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
          <span className="shrink-0 font-medium text-muted-foreground">
            <T>Diagnostic</T>
          </span>
          {itemTitle !== null ? (
            <span className="min-w-0 wrap-break-word font-medium text-foreground">{itemTitle}</span>
          ) : null}
          <span className="text-2xs font-medium text-muted-foreground">{levelLabel}</span>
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

        <div className="flex shrink-0 items-center gap-0.5 ml-auto">
          {hasLongBody ? (
            <button
              type="button"
              aria-label={expanded ? gt`Collapse native diagnostic` : gt`Expand native diagnostic`}
              aria-expanded={expanded}
              aria-controls={bodyId}
              onClick={() => onExpandedChange(!expanded)}
              className={NOTICE_CONTROL_CLASS_NAME}
            >
              <ChevronDownIcon
                aria-hidden="true"
                className={`motion-chevron size-3 ${expanded ? "" : "-rotate-90"}`}
              />
              <span>{expanded ? <T>Collapse</T> : <T>Expand</T>}</span>
            </button>
          ) : null}
          <button
            type="button"
            aria-label={gt`Copy full native diagnostic`}
            onClick={() => copyToClipboard(item.message, undefined)}
            className={NOTICE_CONTROL_CLASS_NAME}
          >
            {isCopied ? (
              <CheckIcon aria-hidden="true" className="size-3 text-muted-foreground" />
            ) : (
              <CopyIcon aria-hidden="true" className="size-3" />
            )}
            <span>{isCopied ? <T>Copied</T> : <T>Copy</T>}</span>
          </button>
        </div>
      </header>

      {hasLongBody ? (
        <div id={bodyId} ref={longBodyRef} className="mt-1 overflow-hidden text-xs">
          <p ref={longBodyContentRef} className="whitespace-pre-wrap text-muted-foreground">
            {expanded ? item.message : boundedPreview(item.message)}
          </p>
        </div>
      ) : (
        <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{item.message}</p>
      )}
      {action !== undefined ? <div className="mt-1 flex justify-end">{action}</div> : null}
    </article>
  );
}
