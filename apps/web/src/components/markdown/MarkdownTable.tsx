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
    <div ref={containerRef} className="chat-markdown-table-container">
      <ScrollArea radius="none" chainVerticalScroll scrollFade className="w-full max-w-full">
        {children}
      </ScrollArea>
      <div
        data-table-copy={finalized ? "ready" : "pending"}
        className="mt-0.5 flex items-center justify-end select-none"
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
