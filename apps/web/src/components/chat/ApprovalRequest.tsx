import {
  approvalTextParts,
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  type ApprovalArgument,
  type ApprovalEdit,
  approvalView,
  type ApprovalView,
} from "@t3tools/client-runtime/work-log/approval-view";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react";
import {
  CodeXmlIcon,
  FilePenIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  ShieldIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import type { PendingApproval } from "../../session-logic";
import { useSurfaceChange } from "~/lib/motion";
import { cn } from "~/lib/utils";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ApprovalBox, ApprovalParts, ApprovalText } from "./ApprovalText";
import { composerFloatingLayerProps } from "./composerEventScope";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";

const APPROVAL_LABELS = {
  command: {
    label: msg("Command approval"),
    detail: msg({ context: "noun, shell command awaiting approval" })`Command`,
  },
  "file-change": { label: msg("File change approval"), detail: msg("File change") },
  "file-read": { label: msg("File read approval"), detail: msg("File to read") },
  permission: { label: msg("App permission approval"), detail: msg("Permission request") },
  "mcp-elicitation": { label: msg("App access approval"), detail: msg("App access request") },
} satisfies Record<PendingApproval["requestKind"], { label: string | Msg; detail: string | Msg }>;

const VIEW_ICONS = {
  command: TerminalIcon,
  code: CodeXmlIcon,
  edit: FilePenIcon,
  write: FilePenIcon,
  tool: WrenchIcon,
  text: ShieldIcon,
} satisfies Record<ApprovalView["kind"], unknown>;

const MAX_PROGRAMS = 8;
const shortFolder = (folder: string) => folder.replace(/^.+\/(?=[^/]+\/[^/]+\/?$)/u, "…/");
const isShort = (arg: ApprovalArgument) => arg.value.length <= 48 && !arg.value.includes("\n");

/** Where it runs, what it starts and its short options: the request at a glance. */
function ApprovalFacts({
  view,
  args,
}: {
  view: ApprovalView;
  args: ReadonlyArray<ApprovalArgument>;
}) {
  const gt = useGT();
  // A short command is its own summary.
  const programs = view.body.length > 160 || view.body.split("\n").length > 2 ? view.programs : [];
  if (!view.folder && programs.length === 0 && args.length === 0) return null;
  // What deletes, stops or publishes is never folded into the count.
  const shown = programs.filter((program, index) => program.careful || index < MAX_PROGRAMS);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 text-2xs text-muted-foreground">
      {view.folder ? (
        <SharedTooltipTrigger
          label={view.folder}
          render={<span className="flex max-w-full min-w-0 items-center gap-1 pe-1" />}
        >
          <FolderIcon aria-label={gt`Runs in`} className="size-3 shrink-0" />
          <span className="truncate">{shortFolder(view.folder)}</span>
        </SharedTooltipTrigger>
      ) : null}
      {shown.map((program) => (
        <code
          key={program.name}
          className={cn(
            "rounded-sm px-1.5 py-px font-mono",
            program.careful
              ? "bg-warning-surface text-warning-foreground"
              : "bg-foreground/6 text-foreground/75",
          )}
        >
          {program.name}
        </code>
      ))}
      {programs.length > shown.length ? <span>+{programs.length - shown.length}</span> : null}
      {args.map((arg) => (
        <span key={arg.name} className="px-1">
          {arg.name} <span className="font-mono text-foreground/75">{arg.value}</span>
        </span>
      ))}
    </div>
  );
}

function ApprovalArguments({ args }: { args: ReadonlyArray<ApprovalArgument> }) {
  return (
    <dl className="grid min-w-0 grid-cols-[fit-content(35%)_1fr] gap-x-3">
      {args.map((arg) => (
        <div key={arg.name} className="contents">
          <dt className="min-w-0 truncate font-sans text-muted-foreground">{arg.name}</dt>
          <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere">
            <ApprovalParts parts={approvalTextParts(arg.value).parts} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ApprovalEdits({ edits }: { edits: ReadonlyArray<ApprovalEdit> }) {
  const lines = edits.flatMap((edit) => [
    ...(edit.removed ? edit.removed.split("\n").map((text) => ({ sign: "-", text })) : []),
    ...(edit.added ? edit.added.split("\n").map((text) => ({ sign: "+", text })) : []),
  ]);
  return lines.map((line, index) => (
    <div
      // oxlint-disable-next-line react/no-array-index-key -- lines never reorder and two may read alike
      key={index}
      className={cn(
        "flex gap-2 whitespace-pre-wrap",
        line.sign === "-" ? "text-diff-deletion-foreground" : "text-diff-addition-foreground",
      )}
    >
      <span aria-hidden className="shrink-0 select-none">
        {line.sign}
      </span>
      <span className="min-w-0 wrap-anywhere">
        <ApprovalParts parts={approvalTextParts(line.text).parts} />
      </span>
    </div>
  ));
}

/**
 * One request for approval, the same wherever it shows: what is about to happen, the command or
 * file itself, then the answers. A long command starts as its first lines and opens in place.
 */
export function ApprovalRequest({
  approval,
  from,
  position,
  actions,
  error,
}: {
  approval: PendingApproval;
  /** The thread that asks, when it is not the one on screen. */
  from?: string | undefined;
  /** Where this one sits among those waiting. */
  position?: ReactNode;
  actions?: ReactNode;
  error?: string | null | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const surfaceRef = useSurfaceChange<HTMLDivElement>(approval.requestId);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [clipped, setClipped] = useState(false);
  const open = openedId === approval.requestId;
  const { pushHooks } = approval;
  const labels = APPROVAL_LABELS[approval.requestKind];
  const view = approvalView(approval, m);
  const Icon = pushHooks
    ? GitBranchIcon
    : approval.requestKind === "file-read"
      ? FileTextIcon
      : VIEW_ICONS[view.kind];
  const sentence =
    approval.requestKind === "permission" || approval.requestKind === "mcp-elicitation";
  const inline = view.kind === "tool" ? [] : view.args.filter(isShort);
  const listed = view.args.filter((arg) => !inline.includes(arg));
  const lineCount = view.body.split("\n").length;
  const live = approval.responseCapability === "live";
  const language =
    view.kind === "command" ? "command" : view.kind === "edit" ? "diff" : view.language;
  const box = "rounded-md bg-foreground/4 px-2.5 py-1.5";
  return (
    <div
      ref={surfaceRef}
      role="group"
      aria-label={
        from
          ? gt`Approval from ${{ title: from }}`
          : m(pushHooks ? PUSH_HOOKS_APPROVAL_LABEL : labels.label)
      }
      className="flex min-w-0 flex-col gap-2 text-xs/4"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon aria-hidden className="size-4 shrink-0 text-warning" />
        <span className="min-w-0 shrink-0 text-sm/5 font-medium text-foreground max-w-full truncate">
          {pushHooks ? m(PUSH_HOOKS_APPROVAL_LABEL) : view.title}
        </span>
        {view.path ? (
          <SharedTooltipTrigger
            label={view.path}
            render={<code className="min-w-0 truncate font-mono text-foreground/85" />}
          >
            {view.path}
          </SharedTooltipTrigger>
        ) : null}
        {approval.appName ? (
          <span className="min-w-0 truncate text-muted-foreground">{approval.appName}</span>
        ) : null}
        {view.purpose ? (
          <SharedTooltipTrigger
            label={view.purpose}
            render={<span className="min-w-0 truncate text-muted-foreground" />}
          >
            {view.purpose}
          </SharedTooltipTrigger>
        ) : null}
        {from ? (
          <SharedTooltipTrigger
            label={from}
            render={
              <span className="ms-auto min-w-0 max-w-1/2 truncate ps-2 text-2xs text-muted-foreground" />
            }
          >
            {from}
          </SharedTooltipTrigger>
        ) : null}
        <span className="flex shrink-0 items-center gap-2 text-2xs text-muted-foreground tabular-nums not-first:ms-auto empty:hidden">
          {approval.fullAccessOverride ? (
            <Popover>
              <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
                {m(FULL_ACCESS_OVERRIDE_QUESTION)}
              </PopoverTrigger>
              <PopoverPopup
                {...composerFloatingLayerProps}
                aria-label={m(FULL_ACCESS_OVERRIDE_QUESTION)}
                tooltipStyle
                side="top"
                className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
              >
                {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
              </PopoverPopup>
            </Popover>
          ) : null}
          {position}
        </span>
      </div>
      {pushHooks ? (
        <div className={cn(box, "flex flex-col gap-1")}>
          <p className="text-foreground select-text! wrap-anywhere">
            {m(PUSH_HOOKS_APPROVAL_QUESTION)}
          </p>
          <PushHooksApprovalDetails pushHooks={pushHooks} />
        </div>
      ) : (
        <>
          <ApprovalFacts view={view} args={inline} />
          {view.edits.length > 0 ? (
            <ApprovalBox
              label={m(labels.detail)}
              className={box}
              open={open}
              clipped={clipped}
              onClipped={setClipped}
            >
              <ApprovalEdits edits={view.edits} />
            </ApprovalBox>
          ) : view.body ? (
            <ApprovalText
              text={view.body}
              label={m(labels.detail)}
              language={language}
              className={sentence ? "font-sans" : box}
              open={open}
              clipped={clipped}
              onClipped={setClipped}
            />
          ) : null}
          {listed.length > 0 ? (
            <ApprovalBox
              className={box}
              open={open}
              {...(view.kind === "tool" ? { clipped, onClipped: setClipped } : {})}
            >
              <ApprovalArguments args={listed} />
            </ApprovalBox>
          ) : null}
          {!view.body && !view.path && view.edits.length === 0 && view.args.length === 0 ? (
            <p className="text-muted-foreground">{gt`The agent sent no details.`}</p>
          ) : null}
          {view.omitted > 0 ? (
            <p className="text-warning-foreground">
              {gt`${plural(
                { count: view.omitted },
                {
                  one: part`${{ omitted: view.omitted.toLocaleString() }} more character is not shown.`,
                  other: part`${{ omitted: view.omitted.toLocaleString() }} more characters are not shown.`,
                },
              )}`}
            </p>
          ) : null}
        </>
      )}
      {approval.reason ? (
        <p className="text-muted-foreground select-text! wrap-anywhere">{approval.reason}</p>
      ) : null}
      {live ? null : (
        <p className="text-warning-foreground">
          {from
            ? gt`Provider process is gone. Interrupt or restart the child thread to respond.`
            : gt`Provider process is gone. Interrupt or restart the run to respond.`}
        </p>
      )}
      {(live && actions) || clipped || open ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {clipped || open ? (
            <InlineButton
              tone="muted"
              aria-expanded={open}
              onClick={() => setOpenedId(open ? null : approval.requestId)}
            >
              {open
                ? gt`Show less`
                : lineCount > 1 && view.edits.length === 0
                  ? gt`${plural(
                      { count: lineCount },
                      {
                        one: part`Show all ${{ count: lineCount }} line`,
                        other: part`Show all ${{ count: lineCount }} lines`,
                      },
                    )}`
                  : gt`Show all`}
            </InlineButton>
          ) : null}
          {live && actions ? (
            <div className="ms-auto flex flex-wrap items-center justify-end gap-1.5">{actions}</div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
