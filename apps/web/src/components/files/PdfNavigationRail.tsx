import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { RenderingCancelledException, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import { memo, useEffect, useRef, useState } from "react";
import { T, useGT } from "gt-react";

import { cn } from "~/lib/utils";

export interface PdfOutlineNode {
  readonly id: string;
  readonly title: string;
  readonly dest: string | ReadonlyArray<unknown> | null;
  readonly items: ReadonlyArray<PdfOutlineNode>;
}

interface RawPdfOutlineNode {
  readonly title: string;
  readonly dest: string | ReadonlyArray<unknown> | null;
  readonly items: ReadonlyArray<RawPdfOutlineNode>;
}

const THUMBNAIL_WIDTH = 132;

function toPdfOutlineNodes(
  items: ReadonlyArray<RawPdfOutlineNode>,
  prefix: string,
): PdfOutlineNode[] {
  return items.map((item, index) => {
    const id = `${prefix}.${index}`;
    return {
      id,
      title: item.title,
      dest: item.dest,
      items: toPdfOutlineNodes(item.items, id),
    };
  });
}

const PdfThumbnailItem = memo(function PdfThumbnailItem(props: {
  readonly pdf: PDFDocumentProxy;
  readonly pageNumber: number;
  readonly active: boolean;
  readonly scrollRoot: HTMLElement | null;
  readonly onSelect: (pageNumber: number) => void;
}) {
  const gt = useGT();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined" || props.pageNumber <= 8,
  );
  const [aspectRatio, setAspectRatio] = useState(0.77);
  const [rendered, setRendered] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks thumbnail visibility with the PDF navigation scroll viewport.
  useEffect(() => {
    const element = buttonRef.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: props.scrollRoot, rootMargin: "240px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.scrollRoot]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- renders and cancels PDF.js thumbnail canvases as their page becomes visible.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void (async () => {
      try {
        const page = await props.pdf.getPage(props.pageNumber);
        if (cancelled) return;
        const unitViewport = page.getViewport({ scale: 1 });
        const scale = THUMBNAIL_WIDTH / unitViewport.width;
        const viewport = page.getViewport({ scale });
        setAspectRatio(viewport.height / viewport.width);
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const staging = document.createElement("canvas");
        staging.width = Math.max(1, Math.floor(viewport.width * dpr));
        staging.height = Math.max(1, Math.floor(viewport.height * dpr));
        renderTask = page.render({
          canvas: staging,
          viewport,
          ...(dpr !== 1 ? { transform: [dpr, 0, 0, dpr, 0, 0] } : {}),
          background: "white",
        });
        await renderTask.promise;
        if (cancelled) return;

        canvas.width = staging.width;
        canvas.height = staging.height;
        canvas.getContext("2d", { alpha: false })?.drawImage(staging, 0, 0);
        staging.width = 0;
        setRendered(true);
      } catch (error) {
        if (!cancelled && !(error instanceof RenderingCancelledException)) return;
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [props.pageNumber, props.pdf, visible]);

  const thumbHeight = Math.max(40, Math.round(THUMBNAIL_WIDTH * aspectRatio));
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => props.onSelect(props.pageNumber)}
      aria-current={props.active ? "page" : undefined}
      aria-label={gt`Page ${{ number: String(props.pageNumber) }}`}
      className={cn(
        "group flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-lg px-2 py-2 outline-none transition-colors",
        "hover:bg-accent/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.active && "bg-accent/70",
      )}
    >
      <div
        data-pdf-slot="thumbnail"
        className={cn(
          "relative overflow-hidden rounded-sm bg-white transition-shadow",
          props.active
            ? "ring-2 ring-primary shadow-md"
            : "ring-1 ring-border/70 shadow-xs group-hover:ring-foreground/25",
        )}
        style={{ width: THUMBNAIL_WIDTH, height: thumbHeight }}
      >
        <canvas
          ref={canvasRef}
          data-pdf-slot="canvas"
          className={cn("h-full w-full object-contain", rendered ? "opacity-100" : "opacity-0")}
        />
      </div>
      <span
        className={cn(
          "rounded-full px-2 py-0.5 font-mono text-3xs tabular-nums transition-colors",
          props.active
            ? "bg-primary/15 font-medium text-foreground"
            : "text-muted-foreground group-hover:text-foreground",
        )}
      >
        {props.pageNumber}
      </span>
    </button>
  );
});

function OutlineTreeItem(props: {
  readonly node: PdfOutlineNode;
  readonly depth: number;
  readonly onNavigate: (dest: string | ReadonlyArray<unknown>) => void;
}) {
  const gt = useGT();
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
            aria-label={expanded ? gt`Collapse section` : gt`Expand section`}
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
            if (props.node.dest !== null) props.onNavigate(props.node.dest);
          }}
          className="min-w-0 flex-1 cursor-pointer text-left leading-snug break-words outline-none focus-visible:underline disabled:cursor-default disabled:opacity-60"
        >
          {props.node.title || gt`Untitled section`}
        </button>
      </div>
      {hasChildren && expanded ? (
        <ul className="space-y-0.5">
          {props.node.items.map((child) => (
            <OutlineTreeItem
              key={child.id}
              node={child}
              depth={props.depth + 1}
              onNavigate={props.onNavigate}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function PdfNavigationRail(props: {
  readonly pdf: PDFDocumentProxy;
  readonly currentPage: number;
  readonly onSelectPage: (pageNumber: number) => void;
  readonly onNavigateDestination: (dest: string | ReadonlyArray<unknown>) => void;
}) {
  const gt = useGT();
  const [outline, setOutline] = useState<ReadonlyArray<PdfOutlineNode>>([]);
  const [tab, setTab] = useState<"thumbnails" | "outline">("thumbnails");
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the PDF outline in sync with its document while ignoring stale loads.
  useEffect(() => {
    let cancelled = false;
    void props.pdf
      .getOutline()
      .then((items) => {
        if (!cancelled) setOutline(items ? toPdfOutlineNodes(items, "outline") : []);
      })
      .catch(() => {
        if (!cancelled) setOutline([]);
      });
    return () => {
      cancelled = true;
    };
  }, [props.pdf]);

  const hasOutline = outline.length > 0;
  const activeTab = hasOutline ? tab : "thumbnails";
  return (
    <aside
      aria-label={gt`Document navigation`}
      className="flex h-full w-48 shrink-0 flex-col border-r border-border/60 bg-background/95 backdrop-blur-md"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border/50 px-2.5">
        {hasOutline ? (
          <div className="flex w-full items-center rounded-md bg-muted/60 p-0.5 text-2xs">
            <button
              type="button"
              onClick={() => setTab("thumbnails")}
              aria-pressed={activeTab === "thumbnails"}
              className={cn(
                "flex-1 cursor-pointer rounded-sm py-1 font-medium transition-colors",
                activeTab === "thumbnails"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <T>Pages</T>
            </button>
            <button
              type="button"
              onClick={() => setTab("outline")}
              aria-pressed={activeTab === "outline"}
              className={cn(
                "flex-1 cursor-pointer rounded-sm py-1 font-medium transition-colors",
                activeTab === "outline"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <T>Outline</T>
            </button>
          </div>
        ) : (
          <div className="flex w-full items-center justify-between text-2xs text-muted-foreground">
            <span className="font-medium text-foreground/80">
              <T>Pages</T>
            </span>
            <span className="font-mono tabular-nums">{props.pdf.numPages}</span>
          </div>
        )}
      </div>

      <div ref={setScrollRoot} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {activeTab === "outline" ? (
          <ul className="space-y-0.5">
            {outline.map((node) => (
              <OutlineTreeItem
                key={node.id}
                node={node}
                depth={0}
                onNavigate={props.onNavigateDestination}
              />
            ))}
          </ul>
        ) : (
          <div className="flex flex-col gap-1">
            {Array.from({ length: props.pdf.numPages }, (_, index) => {
              const pageNumber = index + 1;
              return (
                <PdfThumbnailItem
                  key={pageNumber}
                  pdf={props.pdf}
                  pageNumber={pageNumber}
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
