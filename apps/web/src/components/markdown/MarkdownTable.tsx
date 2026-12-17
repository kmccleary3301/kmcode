import { Check, Copy } from "lucide";
import type { NodeViewProps } from "@stream-mdx/react";
import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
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

type TableChildProps = {
  readonly children?: ReactNode;
  readonly align?: string;
  readonly style?: CSSProperties;
};

function alignTableRows(
  children: ReactNode,
  alignments: ReadonlyArray<"left" | "center" | "right" | null>,
): ReactNode {
  return Children.map(children, (child) => {
    if (!isValidElement<TableChildProps>(child)) return child;
    if (child.type === "table") return child;
    if (child.type === "tr") {
      let column = 0;
      return cloneElement(child, {
        children: Children.map(child.props.children, (cell) => {
          if (
            !isValidElement<TableChildProps>(cell) ||
            (cell.type !== "th" && cell.type !== "td")
          ) {
            return cell;
          }
          const alignment = alignments[column++];
          return alignment === null || alignment === undefined
            ? cell
            : cloneElement(cell, {
                align: alignment,
                style: { ...cell.props.style, textAlign: alignment },
              });
        }),
      });
    }
    return cloneElement(child, {
      children: alignTableRows(child.props.children, alignments),
    });
  });
}

function alignMarkdownTable(
  children: ReactNode,
  alignments: ReadonlyArray<"left" | "center" | "right" | null>,
): ReactNode {
  return Children.map(children, (child) => {
    if (!isValidElement<TableChildProps>(child)) return child;
    if (child.type === "table") {
      return cloneElement(child, {
        children: alignTableRows(child.props.children, alignments),
      });
    }
    if (child.type === Fragment || typeof child.type === "string") {
      return cloneElement(child, {
        children: alignMarkdownTable(child.props.children, alignments),
      });
    }
    return child;
  });
}

export function MarkdownTablePresentation({ children, metadata }: NodeViewProps) {
  return (
    <MarkdownTable>
      {metadata.align ? alignMarkdownTable(children, metadata.align) : children}
    </MarkdownTable>
  );
}

function MarkdownTable({ children }: { readonly children: ReactNode }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gt = useGT();
  const copyLabel = copied ? gt`Copied` : gt`Copy table`;
  const canCopyPng =
    typeof navigator !== "undefined" &&
    typeof ClipboardItem !== "undefined" &&
    typeof navigator.clipboard?.write === "function";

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
      <div className="mt-0.5 flex items-center justify-end select-none">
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
