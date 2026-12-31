import {
  type ApprovalTextPart,
  approvalTextParts,
} from "@t3tools/client-runtime/state/thread-requests";
import { useGT, plural, part as gtPart } from "gt-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { CLOSE_MS, DISCLOSURE_EASING, motionPreference, OPEN_MS } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { ShellCommandBlock } from "./ShellCommandBlock";

/**
 * A request's own words, four lines of them until opened. What does not fit fades out, and
 * `onClipped` tells the card to offer the rest.
 */
export function ApprovalBox({
  children,
  label,
  className,
  detail = "complete",
  open,
  clipped = false,
  fromEnd = false,
  onClipped,
}: {
  children: ReactNode;
  label?: string | undefined;
  className?: string | undefined;
  detail?: "complete" | "cut" | "end";
  open: boolean;
  /** Fades the last line while there is more below it. */
  clipped?: boolean;
  /** Opens scrolled to its last line: the end of the text is what this box is for. */
  fromEnd?: boolean;
  onClipped?: (clipped: boolean) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const rested = useRef({ open, height: 0 });
  // The box itself grows and shrinks, so the buttons under it stay where they are.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows the two heights to ease between
  useLayoutEffect(() => {
    const box = frame.current;
    if (!box) return;
    const from = rested.current;
    const height = box.offsetHeight;
    rested.current = { open, height };
    if (from.open === open || from.height === height || motionPreference(box) !== "full") return;
    box.toggleAttribute("data-dock-resizing", true);
    const glide = box.animate(
      [
        { height: `${from.height}px`, maxHeight: "none", overflowY: "hidden" },
        { height: `${height}px`, maxHeight: "none", overflowY: "hidden" },
      ],
      { duration: open ? OPEN_MS : CLOSE_MS, easing: DISCLOSURE_EASING },
    );
    const land = () => box.toggleAttribute("data-dock-resizing", false);
    glide.finished.then(land, land);
    return () => {
      // Turned back half way, it goes on from where it is.
      if (glide.playState === "running") rested.current.height = box.offsetHeight;
      glide.cancel();
    };
  }, [open]);
  const watch = (content: HTMLElement | null) => {
    const box = content?.parentElement;
    if (!content || !box) return;
    if (fromEnd) box.scrollTop = box.scrollHeight;
    const measure = () => {
      if (box.getAnimations().length === 0) rested.current.height = box.offsetHeight;
      onClipped?.(box.scrollHeight > box.clientHeight + 1);
    };
    measure();
    const stop = observeResize(content, measure);
    return () => {
      stop();
      onClipped?.(false);
    };
  };
  return (
    <div
      ref={frame}
      aria-label={label}
      role={label ? "group" : undefined}
      className={cn(
        "min-w-0 overflow-hidden font-mono text-xs/4.5 text-foreground select-text! focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        open || fromEnd
          ? "max-h-[min(22rem,40dvh)] overflow-y-auto overscroll-contain [scrollbar-width:thin]"
          : "max-h-20.5",
        fromEnd && "max-h-20.5",
        clipped && !open && !fromEnd && "mask-b-from-65% mask-b-to-100%",
        className,
      )}
      data-approval-detail={detail}
      tabIndex={0}
    >
      <div ref={watch}>{children}</div>
    </div>
  );
}

/** Text with each character a screen would not draw shown by name. */
export function ApprovalParts({ parts }: { parts: ReadonlyArray<ApprovalTextPart> }) {
  return parts.map((part, index) =>
    part.named ? (
      // oxlint-disable-next-line react/no-array-index-key -- parts never reorder and two may read alike
      <span key={index} className="rounded-xs bg-warning-surface text-warning-foreground">
        {part.text}
      </span>
    ) : (
      part.text
    ),
  );
}

/**
 * What an approval asks to run, as it will run. Text too long to show in full is shown as its
 * beginning and its end, with a note between them of how much is left out.
 */
export function ApprovalText({
  text,
  label,
  language,
  className,
  open,
  clipped,
  onClipped,
}: {
  text: string;
  label?: string | undefined;
  /** Colors the text as code; "command" picks the shell it is written for. */
  language?: string | undefined;
  className?: string | undefined;
  open: boolean;
  clipped: boolean;
  onClipped: (clipped: boolean) => void;
}) {
  const gt = useGT();
  const { parts, tail, hiddenLength } = approvalTextParts(text);
  const cut = hiddenLength > 0;
  const wrap = cn("whitespace-pre-wrap wrap-anywhere", className);
  // Coloring draws the text itself, so it is only for text that needs no character named.
  const colored = language !== undefined && !cut && parts.length === 1 && !parts[0]!.named;
  return (
    <>
      <ApprovalBox
        label={label}
        className={wrap}
        detail={cut ? "cut" : "complete"}
        open={open}
        clipped={clipped}
        onClipped={onClipped}
      >
        {colored ? (
          <ShellCommandBlock command={text} {...(language === "command" ? {} : { language })} />
        ) : (
          <ApprovalParts parts={parts} />
        )}
      </ApprovalBox>
      {cut ? (
        <>
          <span className="block text-xs text-warning-foreground">
            {gt`${plural(
              { count: hiddenLength },
              {
                one: gtPart`… ${{ hidden: hiddenLength.toLocaleString() }} character in the middle is not shown.`,
                other: gtPart`… ${{ hidden: hiddenLength.toLocaleString() }} characters in the middle are not shown.`,
              },
            )} The text ends with:`}
          </span>
          <ApprovalBox className={wrap} detail="end" open={open} fromEnd>
            <ApprovalParts parts={tail} />
          </ApprovalBox>
        </>
      ) : null}
    </>
  );
}
