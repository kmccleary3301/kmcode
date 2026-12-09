import {
  RenderingCancelledException,
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from "pdfjs-dist";
import { memo, useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { isSafePdfExternalUrl, rotatedDimensions, type PdfPageDimensions } from "./pdfViewerState";

interface ResolvedLinkAnnotation {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly url?: string;
  readonly dest?: string | ReadonlyArray<unknown>;
}

interface PdfPageViewProps {
  readonly pdf: PDFDocumentProxy;
  readonly pageNumber: number;
  readonly baseDimensions: PdfPageDimensions;
  readonly scale: number;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly darkPages: boolean;
  readonly searchQuery: string;
  /** 0-based index of the active search match on this page, or -1 if none. */
  readonly activeMatchInPage: number;
  readonly scrollRoot: HTMLElement | null;
  readonly registerPageElement: (pageNumber: number, element: HTMLDivElement | null) => void;
  readonly onNavigateDestination: (dest: string | ReadonlyArray<unknown>) => void;
}

const MAX_DPR = 2.5;

function clearSearchMarks(container: HTMLElement): void {
  const marks = container.querySelectorAll("mark[data-pdf-match]");
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
    parent.normalize();
  }
}

function applySearchMarks(
  container: HTMLElement,
  rawQuery: string,
  activeMatchInPage: number,
): void {
  clearSearchMarks(container);
  const query = rawQuery.trim().toLowerCase();
  if (!query) return;

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.TEXT_NODE && node.nodeValue && node.nodeValue.length > 0) {
      textNodes.push(node as Text);
    }
    node = walker.nextNode();
  }

  let matchCursor = 0;
  let activeMark: HTMLElement | null = null;

  for (const textNode of textNodes) {
    const text = textNode.nodeValue ?? "";
    const lower = text.toLowerCase();
    if (!lower.includes(query)) continue;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let searchFrom = 0;

    while (searchFrom <= lower.length - query.length) {
      const found = lower.indexOf(query, searchFrom);
      if (found < 0) break;

      if (found > lastIndex) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex, found)));
      }
      const mark = document.createElement("mark");
      const isActive = matchCursor === activeMatchInPage;
      mark.dataset.pdfMatch = isActive ? "active" : "match";
      mark.textContent = text.slice(found, found + query.length);
      if (isActive) activeMark = mark;
      fragment.appendChild(mark);

      matchCursor += 1;
      lastIndex = found + query.length;
      searchFrom = found + Math.max(1, query.length);
    }

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
    textNode.parentNode?.replaceChild(fragment, textNode);
  }

  if (activeMark) {
    activeMark.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
  }
}

export const PdfPageView = memo(function PdfPageView({
  pdf,
  pageNumber,
  baseDimensions,
  scale,
  rotation,
  darkPages,
  searchQuery,
  activeMatchInPage,
  scrollRoot,
  registerPageElement,
  onNavigateDestination,
}: PdfPageViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined" || pageNumber <= 2,
  );
  const [renderedOnce, setRenderedOnce] = useState(false);
  const [textLayerRevision, setTextLayerRevision] = useState(0);
  const [links, setLinks] = useState<ReadonlyArray<ResolvedLinkAnnotation>>([]);

  const dims = rotatedDimensions(baseDimensions, rotation);
  const displayWidth = Math.max(1, Math.round(dims.width * scale));
  const displayHeight = Math.max(1, Math.round(dims.height * scale));

  // Keep a page rendered whenever it is near the scroll viewport or owns the active search match.
  const shouldRender = visible || activeMatchInPage >= 0;

  useEffect(() => {
    const element = containerRef.current;
    registerPageElement(pageNumber, element);
    return () => registerPageElement(pageNumber, null);
  }, [pageNumber, registerPageElement]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const isNear = entries.some((entry) => entry.isIntersecting);
        setVisible(isNear);
      },
      {
        root: scrollRoot,
        rootMargin: "700px 0px",
        threshold: 0,
      },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRoot]);

  // Render HiDPI canvas (double-buffered for flicker-free zoom), selectable text layer, and links.
  useEffect(() => {
    if (!shouldRender) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let activeTextLayer: TextLayer | null = null;
    let loadedPage: PDFPageProxy | null = null;

    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        loadedPage = page;

        const effectiveRotation = (page.rotate + rotation) % 360;
        const viewport = page.getViewport({ scale, rotation: effectiveRotation });
        const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);

        const targetCanvas = canvasRef.current;
        if (targetCanvas && !cancelled) {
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

          targetCanvas.width = staging.width;
          targetCanvas.height = staging.height;
          const ctx = targetCanvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(staging, 0, 0);
          }
          setRenderedOnce(true);
        }

        const textContainer = textLayerRef.current;
        if (textContainer && !cancelled) {
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textContainer.replaceChildren();
          textContainer.style.setProperty("--total-scale-factor", String(viewport.scale));
          const layer = new TextLayer({
            textContentSource: textContent,
            container: textContainer,
            viewport,
          });
          activeTextLayer = layer;
          await layer.render();
          if (cancelled) return;
          setTextLayerRevision((rev) => rev + 1);
        }

        const rawAnnotations = await page.getAnnotations({ intent: "display" });
        if (cancelled) return;
        const resolvedLinks: ResolvedLinkAnnotation[] = [];
        for (const raw of rawAnnotations) {
          if (raw?.subtype !== "Link" || !Array.isArray(raw.rect) || raw.rect.length < 4) {
            continue;
          }
          const rx1 = Number(raw.rect[0] ?? 0);
          const ry1 = Number(raw.rect[1] ?? 0);
          const rx2 = Number(raw.rect[2] ?? 0);
          const ry2 = Number(raw.rect[3] ?? 0);
          const p1 = viewport.convertToViewportPoint(rx1, ry1);
          const p2 = viewport.convertToViewportPoint(rx2, ry2);
          const x1 = Number(p1[0] ?? 0);
          const y1 = Number(p1[1] ?? 0);
          const x2 = Number(p2[0] ?? 0);
          const y2 = Number(p2[1] ?? 0);
          const width = Math.abs(x2 - x1);
          const height = Math.abs(y2 - y1);
          if (width < 2 || height < 2) continue;

          const url =
            typeof raw.url === "string" && isSafePdfExternalUrl(raw.url) ? raw.url : undefined;
          const dest =
            typeof raw.dest === "string" || Array.isArray(raw.dest)
              ? (raw.dest as string | ReadonlyArray<unknown>)
              : undefined;
          if (!url && dest === undefined) continue;

          resolvedLinks.push({
            id: typeof raw.id === "string" ? raw.id : `${pageNumber}-${resolvedLinks.length}`,
            left: Math.min(x1, x2),
            top: Math.min(y1, y2),
            width,
            height,
            ...(url ? { url } : {}),
            ...(dest !== undefined ? { dest } : {}),
          });
        }
        setLinks(resolvedLinks);
      } catch (error) {
        if (cancelled || error instanceof RenderingCancelledException) return;
        // Ignore teardown cancellations when the document reloads or unmounts.
        if (error instanceof Error && error.name === "AbortException") return;
        console.warn(`PDF page ${pageNumber} render failed`, error);
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
      activeTextLayer?.cancel();
      loadedPage?.cleanup();
    };
  }, [pdf, pageNumber, scale, rotation, shouldRender]);

  // Apply search highlights on top of the rendered text layer without re-rendering canvas.
  useEffect(() => {
    const textContainer = textLayerRef.current;
    if (!textContainer || !shouldRender || textLayerRevision === 0) return;
    applySearchMarks(textContainer, searchQuery, activeMatchInPage);
  }, [searchQuery, activeMatchInPage, shouldRender, textLayerRevision]);

  return (
    <div
      ref={containerRef}
      data-pdf-slot="page"
      data-pdf-page={pageNumber}
      data-pdf-dark={darkPages ? "true" : "false"}
      className="relative shrink-0 overflow-hidden select-none"
      style={{
        width: `${displayWidth}px`,
        height: `${displayHeight}px`,
      }}
    >
      <canvas
        ref={canvasRef}
        data-pdf-slot="canvas"
        data-pdf-dark={darkPages ? "true" : "false"}
        className={cn(renderedOnce ? "opacity-100" : "opacity-0")}
      />

      {!renderedOnce ? (
        <div
          aria-hidden="true"
          data-pdf-slot="page-placeholder"
          data-pdf-dark={darkPages ? "true" : "false"}
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <span className="font-mono text-2xs tabular-nums">{pageNumber}</span>
        </div>
      ) : null}

      <div ref={textLayerRef} data-pdf-slot="text-layer" aria-label={`Page ${pageNumber} text`} />

      {links.length > 0 ? (
        <div data-pdf-slot="link-layer">
          {links.map((link) => {
            const style = {
              left: `${link.left}px`,
              top: `${link.top}px`,
              width: `${link.width}px`,
              height: `${link.height}px`,
            };
            if (link.url) {
              return (
                <a
                  key={link.id}
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open link ${link.url}`}
                  data-pdf-slot="link"
                  style={style}
                />
              );
            }
            return (
              <button
                key={link.id}
                type="button"
                aria-label="Jump to section"
                data-pdf-slot="link"
                style={style}
                onClick={() => {
                  if (link.dest !== undefined) onNavigateDestination(link.dest);
                }}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
});
