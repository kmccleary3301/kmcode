import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import { observeScrollFade } from "../../lib/scrollFade";
import { cn } from "../../lib/utils";

const GroupedRows = createContext(false);

/** Groups may span virtualized timeline items. Each part owns its trailing space. */
export function WorkLogBlock({
  layout = "standalone",
  continues = false,
  children,
}: {
  layout?: "standalone" | "group-header" | "group-content";
  continues?: boolean | undefined;
  children: ReactNode;
}) {
  return (
    <div
      data-work-log-block={layout}
      data-work-log-continues={continues ? "true" : undefined}
      className={continues || layout === "group-header" ? "pb-0" : "pb-1"}
    >
      {children}
    </div>
  );
}

export function WorkLogList({ children }: { children: ReactNode }) {
  return (
    <GroupedRows value>
      <div data-work-log-list="" className="step-rail flex min-w-0 flex-col">
        {children}
      </div>
    </GroupedRows>
  );
}

type RowContent = {
  icon?: ReactNode;
  label: ReactNode;
  trailing?: ReactNode;
  wrapLabel?: boolean;
  /** The label's words leave the line for the row's body (useLineTravel), so it may not clip them. */
  labelLeaves?: boolean;
};

const focusRingClassName =
  "rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

type LineProps = Omit<ComponentProps<"div">, "className" | "style" | "children">;

function WorkLogLine({
  icon,
  label,
  trailing,
  wrapLabel,
  labelLeaves,
  ...lineProps
}: RowContent & LineProps) {
  return (
    <div
      {...lineProps}
      data-work-log-line=""
      className={cn(
        "flex min-h-6 min-w-0 items-start gap-2 text-sm leading-6 select-none [&_*]:select-none",
        lineProps.role === "button" && focusRingClassName,
      )}
    >
      {icon ? (
        <span className="step-glyph relative flex h-6 w-4 shrink-0 items-center justify-center">
          {icon}
        </span>
      ) : null}
      <div
        className={cn(
          "min-w-0 flex-1 text-secondary-label",
          wrapLabel
            ? "wrap-anywhere"
            : cn("whitespace-nowrap [&_*]:whitespace-nowrap", !labelLeaves && "truncate"),
        )}
      >
        {label}
      </div>
      {trailing}
    </div>
  );
}

function useRowClassName(interactive: boolean, focusable = interactive) {
  const grouped = use(GroupedRows);
  return cn(
    "group/timeline-row relative w-full min-w-0 rounded-md px-0.5 text-left transition-colors",
    grouped ? "py-0" : "py-0.5",
    interactive && "cursor-pointer",
    focusable && focusRingClassName,
  );
}

export function WorkLogButton({
  icon,
  label,
  trailing,
  wrapLabel = false,
  ...buttonProps
}: RowContent & Omit<ComponentProps<"button">, "className" | "style" | "children">) {
  const className = useRowClassName(true);
  return (
    <button {...buttonProps} type="button" data-work-log-button="" className={className}>
      <WorkLogLine icon={icon} label={label} trailing={trailing} wrapLabel={wrapLabel} />
    </button>
  );
}

type RowProps = Omit<ComponentProps<"div">, "className" | "style"> & {
  toggle?: LineProps | undefined;
};

/**
 * Div disclosure permits selectable detail and nested actions. `toggle` goes on
 * the header line only: assistive tech hides a button's children.
 */
export function WorkLogRow({
  icon,
  label,
  trailing,
  wrapLabel = false,
  labelLeaves = false,
  toggle,
  children,
  ...rowProps
}: RowContent & RowProps) {
  const className = useRowClassName(rowProps.onClick !== undefined, false);
  const detailsId = useId();
  return (
    <div {...rowProps} data-work-log-row="" className={className}>
      <WorkLogLine
        aria-controls={toggle ? detailsId : undefined}
        {...toggle}
        icon={icon}
        label={label}
        trailing={trailing}
        wrapLabel={wrapLabel}
        labelLeaves={labelLeaves}
      />
      {toggle ? <div id={detailsId}>{children}</div> : children}
    </div>
  );
}

const LIVE_EDGE_PX = 4;

export function WorkLogDetails({
  children,
  kind = "text",
  followLive = false,
}: {
  children: ReactNode;
  kind?: "text" | "panel" | "compact-panel" | "media";

  followLive?: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe both the capped viewport and asynchronously rendered Markdown.
  useLayoutEffect(() => {
    if (kind === "text") return observeScrollFade(scrollerRef.current);
  }, [kind]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pins the scroller's scrollTop to the bottom after each commit while following live output
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (followLive && atLiveEdgeRef.current && scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  });
  return (
    <div
      data-work-log-details={kind}
      ref={scrollerRef}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        atLiveEdgeRef.current = scrollHeight - scrollTop - clientHeight <= LIVE_EDGE_PX;
      }}
      className={cn(
        "step-rail cursor-auto",
        kind === "text"
          ? "mb-1 max-h-96 overflow-auto pe-0.5 select-text"
          : kind === "panel"
            ? "mt-0.5 mb-2"
            : kind === "compact-panel"
              ? "my-0.5"
              : "mt-1",
      )}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {kind === "text" ? <div className="flex min-w-0 flex-col gap-3">{children}</div> : children}
    </div>
  );
}
