import { ChevronDownIcon, type LucideIcon } from "lucide-react";
import { use, useId, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { ActivityDisclosurePanel, useActivityDisclosure } from "./ActivityDisclosure";
import { useLineTravel } from "./lineTravel";
import { findRevealRef } from "./markdownFindContext";
import { TranscriptStyleCtx } from "./transcriptStyle";

/** Where a preview line turns into data: `… with task_status {"taskId": …}`. */
const PAYLOAD_START = /\s*[`"']?(?:\{\s*["}]|\[\s*[{"\]])/u;

/** The first line of prose, without the data that trails it. */
export function foldedMessageSummary(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const prose = line.trim();
    if (!prose || prose.startsWith("```")) continue;
    const cut = prose.search(PAYLOAD_START);
    const summary = cut < 0 ? prose : prose.slice(0, cut).trimEnd();
    // Mentioned macOS paths can be NFD; compose them like the chips in the body.
    if (summary) return summary.normalize("NFC");
  }
  return "";
}

/**
 * A message someone else wrote for the user, on one line: who sent it, how it starts and when.
 * It opens in place, at the width it has folded.
 */
export function FoldedMessageCard(props: {
  readonly icon: LucideIcon;
  readonly label: string;
  /** A generic label (not a thread title) never truncates, whatever its length in the UI language. */
  readonly fitLabel?: boolean;
  readonly summary: string;
  /** The summary names what sent it, so it stays when the card opens. The message's own start goes. */
  readonly titled?: boolean;
  readonly time?: ReactNode;
  readonly heading?: ReactNode;
  readonly disclosureKey: string;
  readonly disclosureCache?: Set<string> | undefined;
  /** Find reads the DOM, so what is folded stays mounted but hidden while find is open. */
  readonly findActive?: boolean;
  /** Work rows keep the open state with their scroll anchor. */
  readonly expanded?: boolean;
  readonly onToggle?: () => void;
  /** Not sent yet: dashed and unfilled, like the user's own queued messages. */
  readonly queued?: boolean;
  readonly className?: string;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  const Icon = props.icon;
  const terminal = use(TranscriptStyleCtx) === "terminal";
  const bodyId = useId();
  const disclosure = useActivityDisclosure({
    cache: props.disclosureCache,
    disclosureKey: props.disclosureKey,
    defaultOpen: false,
  });
  const open = props.expanded ?? disclosure.open;
  const revealRef = findRevealRef(() => {
    if (props.expanded === undefined) disclosure.onOpenChange(true);
    else if (!open) props.onToggle?.();
  });
  const { line: travelLine, body: travelBody } = useLineTravel(open);
  const body = (
    <div ref={travelBody} className="folded-message-body">
      <div className="folded-message-text" data-thread-find-text="true">
        {props.children}
      </div>
      {props.footer ? <div className="folded-message-footer">{props.footer}</div> : null}
    </div>
  );

  return (
    <div
      className={cn("folded-message", props.className)}
      data-folded-message
      data-draws-foot
      {...{ [props.queued ? "data-queued-message-bubble" : "data-user-message-bubble"]: "" }}
      data-terminal-user-content={(terminal && !props.queued) || undefined}
    >
      {props.heading}
      <button
        type="button"
        data-user-message-folded-header="true"
        data-terminal-user-folded-header={terminal || undefined}
        className="folded-message-header"
        aria-expanded={open}
        aria-controls={bodyId}
        data-instant={disclosure.instant || undefined}
        onClick={() => {
          props.onToggle?.();
          if (props.expanded === undefined) disclosure.toggle();
        }}
      >
        <span className="user-message-folded-icon" aria-hidden="true">
          <Icon />
        </span>
        <span className="user-message-folded-label" data-fit={props.fitLabel || undefined}>
          {props.label}
        </span>
        <span
          ref={props.titled ? undefined : travelLine}
          className="user-message-folded-summary"
          data-repeated={props.titled ? undefined : ""}
        >
          {props.summary}
        </span>
        {props.time ? <span className="user-message-folded-time">{props.time}</span> : null}
        <ChevronDownIcon
          className={cn("motion-chevron user-message-folded-chevron", open && "rotate-180")}
          aria-hidden
        />
      </button>
      {props.findActive && !open ? (
        // `beforematch` does not bubble, so the reveal listener sits on the hidden fold itself.
        <div ref={revealRef} hidden id={bodyId}>
          {body}
        </div>
      ) : (
        <ActivityDisclosurePanel open={open} instant={disclosure.instant} id={bodyId}>
          {body}
        </ActivityDisclosurePanel>
      )}
    </div>
  );
}
