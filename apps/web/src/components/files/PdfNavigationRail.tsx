import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { RenderingCancelledException, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import { memo, useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { rotatedDimensions, type PdfPageDimensions } from "./pdfViewerState";

export interface PdfOutlineNode {
  readonly id: string;
  readonly title: string;
  readonly dest: string | ReadonlyArray<unknown> | null;
  readonly items: ReadonlyArray<PdfOutlineNode>;
}

interface PdfThumbnailItemProps {
  readonly pdf: PDFDocumentProxy;
  readonly pageNumber: number;
  readonly baseDimensions: PdfPageDimensions;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly darkPages: boolean;
  readonly active: boolean;
  readonly scrollRoot: HTMLElement | null;
  readonly onSelect: (pageNumber: number) => void;
}

const THUMBNAIL_WIDTH = 132;

const PdfThumbnailItem = memo(function PdfThumbnailItem({
  pdf,
  pageNumber,
  baseDimensions,
  rotation,
  darkPages,
  active,
  scrollRoot,
  onSelect,
}: PdfThumbnailItemProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined" || pageNumber <= 8,
  );
  const [rendered, setRendered] = useState(false);

  const dims = rotatedDimensions(baseDimensions, rotation);
  const thumbScale = dims.width > 0 ? THUMBNAIL_WIDTH / dims.width : 0.2;
  const thumbHeight = Math.max(40, Math.round(dims.height * thumbScale));

  useEffect(() => {
    const el = buttonRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: scrollRoot, rootMargin: "240px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        const effectiveRotation = (page.rotate + rotation) % 360;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: thumbScale, rotation: effectiveRotation });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const staging = document.createElement("canvas");
        staging.width = Math.max(1, Math.floor(viewport.width * dpr));
        staging.height = Math.max(1, Math.floor(viewport.height * dpr));
        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;

        renderTask = page.render({
          canvas: staging,
          viewport,
          ...(transform ? { transform } : {}),
        });
        await renderTask.promise;
        if (cancelled) return;

        canvas.width = staging.width;
        canvas.height = staging.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(staging, 0, 0);
        }
        setRendered(true);
      } catch (error) {
        if (cancelled || error instanceof RenderingCancelledException) return;
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdf, pageNumber, thumbScale, rotation, visible]);

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => onSelect(pageNumber)}
      aria-current={active ? "page" : undefined}
      aria-label={`Page ${pageNumber}`}
      className={cn(
        "group flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-lg px-2 py-2 outline-none transition-colors",
        "hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-ring",
        active && "bg-accent/70",
      )}
    >
      <div
        data-pdf-slot="thumbnail"
        data-pdf-dark={darkPages ? "true" : "false"}
        className={cn(
          "relative overflow-hidden rounded-sm transition-shadow",
          active
            ? "ring-2 ring-primary shadow-md"
            : "ring-1 ring-border/70 shadow-xs group-hover:ring-foreground/25",
        )}
        style={{ width: `${THUMBNAIL_WIDTH}px`, height: `${thumbHeight}px` }}
      >
        <canvas
          ref={canvasRef}
          data-pdf-slot="canvas"
          data-pdf-dark={darkPages ? "true" : "false"}
          className={cn(rendered ? "opacity-100" : "opacity-0")}
        />
      </div>
      <span
        className={cn(
          "rounded-full px-2 py-0.5 font-mono text-3xs tabular-nums transition-colors",
          active
            ? "bg-primary/15 font-medium text-foreground"
            : "text-muted-foreground group-hover:text-foreground",
        )}
      >
        {pageNumber}
      </span>
    </button>
  );
});

function OutlineTreeItem(props: {
  readonly node: PdfOutlineNode;
  readonly depth: number;
  readonly onNavigateDestination: (dest: string | ReadonlyArray<unknown>) => void;
}) {
  const [expanded, setExpanded] = useState(props.depth < 1);
  const hasChildren = props.node.items.length > 0;

  return (
    <li>
      <div
        className="flex items-start gap-1 rounded-md py-1 pr-2 text-xs text-foreground/85 hover:bg-accent/60 hover:text-foreground"
        style={{ paddingLeft: `${props.depth * 12 + 6}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-label={expanded ? "Collapse section" : "Expand section"}
            onClick={() => setExpanded((current) => !current)}
            className="mt-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {expanded ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronRightIcon className="size-3" />
            )}
          </button>
        ) : (
          <span className="size-4 shrink-0" />
        )}
        <button
          type="button"
          disabled={props.node.dest === null}
          onClick={() => {
            if (props.node.dest !== null) {
              props.onNavigateDestination(props.node.dest);
            }
          }}
          className="min-w-0 flex-1 cursor-pointer text-left leading-snug break-words outline-none focus-visible:underline disabled:cursor-default disabled:opacity-60"
        >
          {props.node.title || "Untitled section"}
        </button>
      </div>
      {hasChildren && expanded ? (
        <ul className="space-y-0.5">
          {props.node.items.map((child) => (
            <OutlineTreeItem
              key={child.id}
              node={child}
              depth={props.depth + 1}
              onNavigateDestination={props.onNavigateDestination}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function PdfNavigationRail(props: {
  readonly pdf: PDFDocumentProxy;
  readonly pageDimensions: ReadonlyArray<PdfPageDimensions>;
  readonly currentPage: number;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly darkPages: boolean;
  readonly outline: ReadonlyArray<PdfOutlineNode>;
  readonly onSelectPage: (pageNumber: number) => void;
  readonly onNavigateDestination: (dest: string | ReadonlyArray<unknown>) => void;
}) {
  const hasOutline = props.outline.length > 0;
  const [tab, setTab] = useState<"thumbnails" | "outline">("thumbnails");
  const activeTab = hasOutline ? tab : "thumbnails";
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);

  return (
    <aside
      aria-label="Document navigation"
      className="flex h-full w-48 shrink-0 flex-col border-r border-border/60 bg-background/95 backdrop-blur-md"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border/50 px-2.5">
        {hasOutline ? (
          <div className="flex w-full items-center rounded-md bg-muted/60 p-0.5 text-2xs">
            <button
              type="button"
              onClick={() => setTab("thumbnails")}
              className={cn(
                "flex-1 cursor-pointer rounded-sm py-1 font-medium transition-colors",
                activeTab === "thumbnails"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Pages
            </button>
            <button
              type="button"
              onClick={() => setTab("outline")}
              className={cn(
                "flex-1 cursor-pointer rounded-sm py-1 font-medium transition-colors",
                activeTab === "outline"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Outline
            </button>
          </div>
        ) : (
          <div className="flex w-full items-center justify-between text-2xs text-muted-foreground">
            <span className="font-medium text-foreground/80">Pages</span>
            <span className="font-mono tabular-nums">{props.pageDimensions.length}</span>
          </div>
        )}
      </div>

      <div ref={setScrollRoot} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {activeTab === "outline" ? (
          <ul className="space-y-0.5">
            {props.outline.map((node) => (
              <OutlineTreeItem
                key={node.id}
                node={node}
                depth={0}
                onNavigateDestination={props.onNavigateDestination}
              />
            ))}
          </ul>
        ) : (
          <div className="flex flex-col gap-1">
            {props.pageDimensions.map((dims, index) => {
              const pageNumber = index + 1;
              return (
                <PdfThumbnailItem
                  key={pageNumber}
                  pdf={props.pdf}
                  pageNumber={pageNumber}
                  baseDimensions={dims}
                  rotation={props.rotation}
                  darkPages={props.darkPages}
                  active={pageNumber === props.currentPage}
                  scrollRoot={scrollRoot}
                  onSelect={props.onSelectPage}
                />
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
