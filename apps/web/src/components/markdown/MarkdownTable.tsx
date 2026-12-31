import { Check, Copy } from "lucide";
import type { NodeViewProps } from "@stream-mdx/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  serializeTableElementForChat,
  serializeTableElementToCsv,
  serializeTableElementToHtml,
  serializeTableElementToMarkdown,
} from "../../markdown-clipboard";
import { namedClipboardTarget, writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { renderTablePng } from "./tablePng";
import { MorphIcon } from "../MorphIcon";
import { T, useGT } from "gt-react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ARRIVE_EASING, MOTION_MS, carryFrom, motionPreference } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { reportMarkdownActionFailure } from "./markdownContext";

export function MarkdownTablePresentation({ children, metadata }: NodeViewProps) {
  return (
    <MarkdownTable
      finalized={metadata.isFinalized}
      {...(metadata.align === undefined ? {} : { alignments: metadata.align })}
    >
      {children}
    </MarkdownTable>
  );
}

function MarkdownTable({
  children,
  alignments,
  finalized,
}: {
  readonly finalized: boolean;
  readonly children: ReactNode;
  readonly alignments?: ReadonlyArray<"left" | "center" | "right" | null>;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gt = useGT();
  const copyLabel = copied ? gt`Copied` : gt`Copy table`;
  const canCopyPng =
    typeof navigator !== "undefined" &&
    typeof ClipboardItem !== "undefined" &&
    typeof navigator.clipboard?.write === "function";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronizes parsed alignment with rendered table cells for clipboard serialization.
  useLayoutEffect(() => {
    const table = containerRef.current?.querySelector("table");
    if (!table || !alignments) return;
    for (const row of table.rows) {
      for (const [column, cell] of [...row.cells].entries()) {
        const alignment = alignments[column];
        if (alignment === null || alignment === undefined) continue;
        cell.align = alignment;
        cell.style.textAlign = alignment;
      }
    }
  }, [alignments]);

  // Preserve the text edge, including when the last row and finalization arrive together.
  const previousColumns = useRef<{
    table: HTMLTableElement;
    anchors: number[];
    rows: number;
    width: number;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Carry measured column offsets before paint, only while the table grows.
  useLayoutEffect(() => {
    const table = containerRef.current?.querySelector("table");
    if (
      !table ||
      (!previousColumns.current && (finalized || !table.closest("[data-revealing]"))) ||
      motionPreference(table) !== "full"
    )
      return;
    const measure = () => {
      const previous = previousColumns.current;
      // offsetLeft and offsetWidth round independently. Sum fractional widths
      // so a fixed right edge doesn't move by a pixel when columns redistribute.
      const rtl = getComputedStyle(table).direction === "rtl";
      let width = 0;
      const anchors = Array.from(table.rows[0]?.cells ?? [], (cell) => {
        const alignment = cell.style.textAlign;
        const cellWidth = cell.getBoundingClientRect().width;
        const start = width;
        width += cellWidth;
        if (alignment === "center") return (start + width) / 2;
        return alignment === (rtl ? "left" : "right") ? width : start;
      });
      previousColumns.current = { table, anchors, rows: table.rows.length, width };
      if (previous?.table !== table || previous.width !== width) return;
      anchors.forEach((x, column) => {
        const by = ((previous.anchors[column] ?? x) - x) * (rtl ? -1 : 1);
        if (Math.abs(by) < 1) return;
        for (let i = 0; i < Math.min(previous.rows, table.rows.length); i++) {
          const cell = table.rows[i]?.cells[column];
          if (cell)
            carryFrom(
              cell,
              { translate: `${by}px` },
              { translate: "0px" },
              { duration: MOTION_MS, easing: ARRIVE_EASING },
            );
        }
      });
    };
    measure();
    if (finalized) {
      previousColumns.current = null;
      return;
    }
    return observeResize([table, ...Array.from(table.rows[0]?.cells ?? [])], measure);
  }, [finalized]);

  const markCopied = () => {
    clearTimeout(copiedTimerRef.current ?? undefined);
    setCopied(true);
    copiedTimerRef.current = setTimeout(() => {
      setCopied(false);
      copiedTimerRef.current = null;
    }, 1200);
  };

  const handleCopy = (format: "markdown" | "csv" | "html" | "chat") => {
    const table = containerRef.current?.querySelector("table");
    if (!table) return;
    if (format === "chat") {
      const payload = serializeTableElementForChat(table);
      void writeTextToClipboard(payload.text, namedClipboardTarget("table for chat apps"), {
        "text/html": payload.html,
      }).then(markCopied, (cause) =>
        reportMarkdownActionFailure({ operation: "copy-table", format }, cause),
      );
      return;
    }
    const text =
      format === "csv" ? serializeTableElementToCsv(table) : serializeTableElementToMarkdown(table);
    const html =
      format === "html" ? `<meta charset="utf-8">${serializeTableElementToHtml(table)}` : undefined;
    void writeTextToClipboard(
      text,
      namedClipboardTarget(`table as ${format}`),
      html ? { "text/html": html } : undefined,
    ).then(markCopied, (cause) =>
      reportMarkdownActionFailure({ operation: "copy-table", format }, cause),
    );
  };

  const handleCopyPng = async () => {
    const table = containerRef.current?.querySelector("table");
    if (
      !table ||
      typeof ClipboardItem === "undefined" ||
      typeof navigator === "undefined" ||
      !navigator.clipboard?.write
    ) {
      return;
    }
    try {
      const image = await renderTablePng(table);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
      markCopied();
    } catch (cause) {
      reportMarkdownActionFailure({ operation: "copy-table", format: "png" }, cause);
    }
  };

  // Clears the outstanding clipboard feedback timer when this table unmounts.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the timer resource from updating React state after unmount.
  useEffect(
    () => () => {
      if (copiedTimerRef.current != null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    [],
  );

  return (
    <div
      ref={containerRef}
      data-growing={!finalized || undefined}
      className="chat-markdown-table-container group/table relative"
    >
      {/* A column that slides to its new place reads as overflow. The edge waits for the last row. */}
      <ScrollArea
        radius="none"
        chainVerticalScroll
        scrollFade={finalized}
        className="w-full max-w-full"
      >
        {children}
      </ScrollArea>
      {/* Over the heading row, like a code block's actions, so the table takes only its own room. */}
      <div
        className={cn(
          "absolute end-1.5 top-1.5 rounded-md bg-background transition-opacity duration-150 select-none has-focus-visible:opacity-100 group-hover/table:opacity-100 has-data-popup-open:opacity-100 [@media(hover:hover)]:opacity-0",
          !finalized && "invisible",
        )}
      >
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={copyLabel}
                    />
                  }
                />
              }
            >
              <MorphIcon aria-hidden className="size-3" icon={copied ? Check : Copy} />
            </TooltipTrigger>
            <TooltipPopup side="top">{copyLabel}</TooltipPopup>
          </Tooltip>
          <MenuPopup align="end">
            <MenuItem onClick={() => handleCopy("markdown")}>
              <T>Copy as Markdown</T>
            </MenuItem>
            <MenuItem onClick={() => handleCopy("csv")}>
              <T>Copy as CSV</T>
            </MenuItem>
            <MenuItem onClick={() => handleCopy("html")}>
              <T>Copy as HTML</T>
            </MenuItem>
            <MenuItem onClick={() => handleCopy("chat")}>
              <T>Copy for chat apps</T>
            </MenuItem>
            {canCopyPng ? (
              <MenuItem onClick={() => void handleCopyPng()}>
                <T>Copy as PNG</T>
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}
