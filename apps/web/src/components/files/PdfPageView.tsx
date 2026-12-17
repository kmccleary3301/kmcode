import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { TextLayer, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { msg, useGT } from "gt-react";

import { m } from "~/i18n/messages";
import { pdfFindMatchRuns } from "./pdfLayout";

type PdfLink = { readonly box: readonly [number, number, number, number] } & (
  | { readonly url: string }
  | { readonly page: number }
);

export function PdfPageView(props: {
  readonly document: PDFDocumentProxy;
  readonly index: number;
  readonly width: number;
  readonly query: string;
  readonly onSize: (index: number, ratio: number) => void;
  readonly onError: (error: string) => void;
  readonly onPageLink: (index: number) => void;
  readonly onResolvePageLink: (dest: unknown) => Promise<number | null>;
  readonly onOpenLink: ((url: string, event: MouseEvent) => void) | undefined;
}) {
  const gt = useGT();
  const [links, setLinks] = useState<ReadonlyArray<PdfLink>>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const painted = useRef<PDFDocumentProxy>(null);
  const { document: pdf, index, width, onSize, onError, onResolvePageLink } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps PDF.js canvas and text layers synchronized with the page and cancels render resources on change.
  useEffect(() => {
    let cancelled = false;
    let paint: RenderTask | undefined;
    let layer: TextLayer | undefined;
    let loadedPage: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      if (painted.current === pdf) {
        await new Promise((resolve) => (timer = setTimeout(resolve, 150)));
      }
      const page = await pdf.getPage(index + 1);
      loadedPage = page;
      if (cancelled || !canvas.current || !text.current) {
        page.cleanup();
        return;
      }
      const natural = page.getViewport({ scale: 1 });
      onSize(index, natural.height / natural.width);
      const viewport = page.getViewport({ scale: width / natural.width });
      const ratio = Math.min(
        2,
        window.devicePixelRatio || 1,
        Math.sqrt((8 * 1024 * 1024) / (viewport.width * viewport.height)),
      );
      const buffer = document.createElement("canvas");
      buffer.width = Math.ceil(viewport.width * ratio);
      buffer.height = Math.ceil(viewport.height * ratio);
      paint = page.render({
        canvas: buffer,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        background: "white",
      });
      text.current.replaceChildren();
      text.current.style.setProperty("--total-scale-factor", String(viewport.scale));
      layer = new TextLayer({
        container: text.current,
        viewport,
        textContentSource: page.streamTextContent(),
      });
      const shown = paint.promise.then(() => {
        if (cancelled || !canvas.current) return;
        canvas.current.width = buffer.width;
        canvas.current.height = buffer.height;
        canvas.current.getContext("2d", { alpha: false })?.drawImage(buffer, 0, 0);
        buffer.width = 0;
        painted.current = pdf;
      });
      const linked = page.getAnnotations({ intent: "display" }).then(async (annotations) => {
        const found: PdfLink[] = [];
        for (const annotation of annotations) {
          if (annotation.subtype !== "Link") continue;
          const [x1, y1] = viewport.convertToViewportPoint(annotation.rect[0], annotation.rect[1]);
          const [x2, y2] = viewport.convertToViewportPoint(annotation.rect[2], annotation.rect[3]);
          const box: readonly [number, number, number, number] = [
            Math.min(x1, x2) / viewport.width,
            Math.min(y1, y2) / viewport.height,
            Math.abs(x2 - x1) / viewport.width,
            Math.abs(y2 - y1) / viewport.height,
          ];
          if (typeof annotation.url === "string" && /^https?:\/\//i.test(annotation.url)) {
            found.push({ box, url: annotation.url });
            continue;
          }
          const target = await onResolvePageLink(annotation.dest).catch(() => null);
          if (target !== null && target >= 0 && target < pdf.numPages) {
            found.push({ box, page: target });
          }
        }
        if (!cancelled) setLinks(found);
      });
      await Promise.all([shown, layer.render(), linked.catch(() => undefined)]);
    })().catch((cause: unknown) => {
      if (!cancelled)
        onError(thrownErrorMessage(cause, m) ?? m(msg("This PDF page could not render.")));
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      paint?.cancel();
      layer?.cancel();
      void Promise.allSettled([paint?.promise]).then(() => loadedPage?.cleanup());
    };
  }, [index, onError, onResolvePageLink, onSize, pdf, width]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps search highlights synchronized with PDF.js text-layer DOM mutations.
  useEffect(() => {
    const node = text.current;
    if (!node) return;
    if (!props.query.trim()) {
      for (const hit of node.querySelectorAll(".pdf-find-match")) {
        hit.classList.remove("pdf-find-match");
      }
      return;
    }
    const mark = () => {
      const elements = Array.from(node.querySelectorAll('span[role="presentation"], br'));
      const hits = pdfFindMatchRuns(
        elements.map((element) => (element.tagName === "BR" ? "\n" : (element.textContent ?? ""))),
        props.query,
      );
      elements.forEach((element, elementIndex) =>
        element.classList.toggle("pdf-find-match", hits[elementIndex] ?? false),
      );
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [props.query]);

  return (
    <>
      <canvas
        ref={canvas}
        aria-label={gt`Page ${{ number: String(index + 1) }}`}
        className="block h-full w-full"
      />
      <div ref={text} data-pdf-text-layer />
      {links.length > 0 ? (
        <div className="pointer-events-none absolute inset-0">
          {links.map((link) => {
            const [left, top, linkWidth, height] = link.box;
            const key = `${link.box.join()}:${"url" in link ? link.url : link.page}`;
            const style = {
              left: `${left * 100}%`,
              top: `${top * 100}%`,
              width: `${linkWidth * 100}%`,
              height: `${height * 100}%`,
            };
            return "url" in link ? (
              <a
                key={key}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={link.url}
                className="pointer-events-auto absolute"
                style={style}
                onClick={(event) => {
                  if (!props.onOpenLink) return;
                  event.preventDefault();
                  props.onOpenLink(link.url, event);
                }}
              />
            ) : (
              <a
                key={key}
                href={`#page=${link.page + 1}`}
                aria-label={gt`Page ${{ number: String(link.page + 1) }}`}
                className="pointer-events-auto absolute"
                style={style}
                onClick={(event) => {
                  event.preventDefault();
                  props.onPageLink(link.page);
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) event.preventDefault();
                }}
              />
            );
          })}
        </div>
      ) : null}
    </>
  );
}
