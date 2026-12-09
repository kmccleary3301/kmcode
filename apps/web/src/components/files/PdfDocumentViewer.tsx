import * as Schema from "effect/Schema";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  LockIcon,
  Maximize2Icon,
  MinusIcon,
  MoonIcon,
  PanelLeftIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SunIcon,
  XIcon,
} from "lucide-react";
import {
  GlobalWorkerOptions,
  PasswordException,
  PasswordResponses,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { Toggle } from "~/components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTheme } from "~/hooks/useTheme";

import { FileSurfaceFailure } from "./fileSurfaceChrome";
import { PdfNavigationRail, type PdfOutlineNode } from "./PdfNavigationRail";
import { PdfPageView } from "./PdfPageView";
import {
  PDF_ZOOM_PRESETS,
  clampPageNumber,
  clampZoom,
  computeReadingProgress,
  computeVisiblePageNumber,
  findPdfTextMatches,
  normalizeRotation,
  pdfSourceIdentity,
  resolveEffectiveScale,
  resolvePdfDarkPages,
  stepSearchMatchIndex,
  stepZoom,
  togglePdfDarkPages,
  type PdfPageAppearance,
  type PdfPageDimensions,
  type PdfZoomMode,
} from "./pdfViewerState";
import "./pdfViewer.css";

if (typeof window !== "undefined") {
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

const PDF_PAGE_APPEARANCE_STORAGE_KEY = "t3code.pdfPageAppearance";
const PDF_PAGE_APPEARANCE_SCHEMA = Schema.Literals(["auto", "original", "dark"]);

interface LoadedPdfDocument {
  readonly src: string;
  readonly identity: string;
  readonly loadingTask: PDFDocumentLoadingTask;
  readonly proxy: PDFDocumentProxy;
  readonly pageDimensions: ReadonlyArray<PdfPageDimensions>;
  readonly outline: ReadonlyArray<PdfOutlineNode>;
}

function normalizeOutlineNodes(
  raw: ReadonlyArray<{
    readonly title?: string;
    readonly dest?: string | ReadonlyArray<unknown> | null;
    readonly items?: ReadonlyArray<unknown>;
  }> | null,
  prefix = "outline",
): ReadonlyArray<PdfOutlineNode> {
  if (!raw || raw.length === 0) return [];
  return raw.map((item, index) => {
    const id = `${prefix}-${index}`;
    return {
      id,
      title: typeof item.title === "string" ? item.title : "",
      dest:
        typeof item.dest === "string" || Array.isArray(item.dest)
          ? (item.dest as string | ReadonlyArray<unknown>)
          : null,
      items: Array.isArray(item.items)
        ? normalizeOutlineNodes(
            item.items as ReadonlyArray<{
              readonly title?: string;
              readonly dest?: string | ReadonlyArray<unknown> | null;
              readonly items?: ReadonlyArray<unknown>;
            }>,
            id,
          )
        : [],
    };
  });
}

function DockActionButton(props: {
  readonly label: string;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          props.active === undefined ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={props.disabled ?? false}
              aria-label={props.label}
              onClick={props.onClick}
            >
              {props.children}
            </Button>
          ) : (
            <Toggle
              variant="ghost"
              size="sm"
              pressed={props.active}
              disabled={props.disabled ?? false}
              aria-label={props.label}
              onPressedChange={() => props.onClick()}
            >
              {props.children}
            </Toggle>
          )
        }
      />
      <TooltipPopup side="top">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

function DockDivider() {
  return <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border/65" />;
}

function readPaintedDocumentAppearance(fallback: "light" | "dark"): "light" | "dark" {
  if (typeof document === "undefined") return fallback;
  const root = document.documentElement;
  if (root.classList.contains("dark")) return "dark";
  if (root.dataset.t3AppearanceActive === "true") return "light";
  return fallback;
}

function subscribeDocumentAppearance(onStoreChange: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-t3-appearance-active"],
  });
  return () => observer.disconnect();
}

function useDocumentAppearance(resolvedTheme: "light" | "dark"): "light" | "dark" {
  const getSnapshot = useCallback(
    () => readPaintedDocumentAppearance(resolvedTheme),
    [resolvedTheme],
  );
  return useSyncExternalStore(subscribeDocumentAppearance, getSnapshot, () => resolvedTheme);
}

export interface PdfDocumentViewerHandle {
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly resetZoom: () => void;
  readonly reload: () => void;
}

export type PdfDocumentLoadResult =
  | Uint8Array
  | { readonly kind: "pdf"; readonly data: Uint8Array }
  | { readonly kind: "not-pdf" };

export default function PdfDocumentViewer(props: {
  readonly src: string;
  readonly title: string;
  readonly loadData?: (signal: AbortSignal) => Promise<PdfDocumentLoadResult>;
  readonly reloadRevision?: number;
  readonly onNotPdf?: () => void;
  readonly viewerRef?: Ref<PdfDocumentViewerHandle>;
}) {
  const { resolvedTheme } = useTheme();
  const appAppearance = useDocumentAppearance(resolvedTheme);
  const [pageAppearance, setPageAppearance] = useLocalStorage<PdfPageAppearance, PdfPageAppearance>(
    PDF_PAGE_APPEARANCE_STORAGE_KEY,
    "auto",
    PDF_PAGE_APPEARANCE_SCHEMA,
  );
  const darkPages = resolvePdfDarkPages(pageAppearance, appAppearance);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pageElementsRef = useRef(new Map<number, HTMLDivElement>());
  const loadedDocRef = useRef<LoadedPdfDocument | null>(null);
  const previousIdentityRef = useRef<string | null>(null);
  const invokeLoadData = useEffectEvent((signal: AbortSignal) => {
    const loadData = props.loadData;
    if (!loadData) throw new Error("PDF data loader is unavailable.");
    return loadData(signal);
  });
  const notifyNotPdf = useEffectEvent(() => {
    props.onNotPdf?.();
  });
  const hasLoadData = props.loadData !== undefined;

  const [doc, setDoc] = useState<LoadedPdfDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadCounter, setReloadCounter] = useState(0);

  // Password-protected PDF flow.
  const [passwordNeeded, setPasswordNeeded] = useState<{
    readonly incorrect: boolean;
  } | null>(null);
  const [submittedPassword, setSubmittedPassword] = useState<string | undefined>(undefined);
  const [passwordDraft, setPasswordDraft] = useState("");

  // Navigation, zoom, rotation, and reading chrome state.
  const [railOpen, setRailOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [readingProgress, setReadingProgress] = useState(0);
  const [zoomMode, setZoomMode] = useState<PdfZoomMode>("fit-width");
  const [customScale, setCustomScale] = useState(1);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);
  const [containerSize, setContainerSize] = useState<PdfPageDimensions>({
    width: 720,
    height: 900,
  });

  // In-document search state (lazy text extraction on first open).
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [pageTexts, setPageTexts] = useState<ReadonlyMap<number, string>>(() => new Map());
  const [indexingSearch, setIndexingSearch] = useState(false);

  const identity = useMemo(() => pdfSourceIdentity(props.src), [props.src]);

  // Measure the scroll stage so fit-width / fit-page respond smoothly to panel resizes.
  useEffect(() => {
    if (!scrollEl) return;
    const updateSize = () => {
      setContainerSize((current) => {
        const nextWidth = Math.round(scrollEl.clientWidth);
        const nextHeight = Math.round(scrollEl.clientHeight);
        if (current.width === nextWidth && current.height === nextHeight) return current;
        return { width: nextWidth, height: nextHeight };
      });
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl]);

  const effectiveReloadRevision = reloadCounter + (props.reloadRevision ?? 0);

  // Load (or live-refresh) the PDF document via PDF.js.
  useEffect(() => {
    let cancelled = false;
    const isSameDocument = previousIdentityRef.current === identity && effectiveReloadRevision >= 0;
    previousIdentityRef.current = identity;

    if (!isSameDocument) {
      setLoading(true);
      setError(null);
      setPasswordNeeded(null);
      setSubmittedPassword(undefined);
      setPasswordDraft("");
      setCurrentPage(1);
      setPageDraft(null);
      setReadingProgress(0);
      setRotation(0);
      setSearchQuery("");
      setActiveMatchIndex(0);
      setPageTexts(new Map());
    } else {
      setError(null);
      setPasswordNeeded(null);
    }

    const abortController = new AbortController();
    let loadingTask: PDFDocumentLoadingTask | null = null;

    void (async () => {
      try {
        let documentSource: { url: string } | { data: Uint8Array };
        if (hasLoadData) {
          const loaded = await invokeLoadData(abortController.signal);
          if (cancelled) return;
          if (!(loaded instanceof Uint8Array)) {
            if (loaded.kind === "not-pdf") {
              setLoading(false);
              notifyNotPdf();
              return;
            }
            documentSource = { data: loaded.data };
          } else {
            documentSource = { data: loaded };
          }
        } else {
          documentSource = { url: props.src };
        }

        loadingTask = getDocument({
          ...documentSource,
          ...(submittedPassword !== undefined ? { password: submittedPassword } : {}),
        });
        const activeLoadingTask = loadingTask;
        const proxy = await activeLoadingTask.promise;
        if (cancelled) {
          void activeLoadingTask.destroy();
          return;
        }

        const firstPage = await proxy.getPage(1);
        if (cancelled) {
          void activeLoadingTask.destroy();
          return;
        }
        const firstViewport = firstPage.getViewport({ scale: 1 });
        const fallbackDims: PdfPageDimensions = {
          width: firstViewport.width,
          height: firstViewport.height,
        };
        const initialDimensions: PdfPageDimensions[] = Array.from(
          { length: proxy.numPages },
          () => fallbackDims,
        );

        const rawOutline = await proxy.getOutline().catch(() => null);
        if (cancelled) {
          void activeLoadingTask.destroy();
          return;
        }
        const outline = normalizeOutlineNodes(rawOutline);

        const nextLoaded: LoadedPdfDocument = {
          src: props.src,
          identity,
          loadingTask: activeLoadingTask,
          proxy,
          pageDimensions: initialDimensions,
          outline,
        };

        const previous = loadedDocRef.current;
        loadedDocRef.current = nextLoaded;
        setDoc(nextLoaded);
        setLoading(false);
        setPasswordNeeded(null);
        setCurrentPage((page) => clampPageNumber(page, proxy.numPages));
        setPageTexts(new Map());

        if (previous && previous.loadingTask !== activeLoadingTask) {
          void previous.loadingTask.destroy();
        }

        // Refine dimensions for mixed portrait/landscape PDFs in small batches without blocking first paint.
        if (proxy.numPages > 1) {
          const refined = [...initialDimensions];
          let changed = false;
          const batchSize = 8;
          for (let start = 2; start <= proxy.numPages; start += batchSize) {
            if (cancelled) return;
            const end = Math.min(proxy.numPages, start + batchSize - 1);
            const batchIndices = Array.from(
              { length: end - start + 1 },
              (_, offset) => start + offset,
            );
            const results = await Promise.all(
              batchIndices.map(async (pageNum) => {
                const page = await proxy.getPage(pageNum);
                const vp = page.getViewport({ scale: 1 });
                return { pageNum, width: vp.width, height: vp.height };
              }),
            );
            if (cancelled) return;
            for (const entry of results) {
              const existing = refined[entry.pageNum - 1];
              if (
                existing &&
                (Math.abs(existing.width - entry.width) > 1 ||
                  Math.abs(existing.height - entry.height) > 1)
              ) {
                refined[entry.pageNum - 1] = { width: entry.width, height: entry.height };
                changed = true;
              }
            }
          }
          if (changed && !cancelled && loadedDocRef.current === nextLoaded) {
            const updated: LoadedPdfDocument = {
              ...nextLoaded,
              pageDimensions: refined,
            };
            loadedDocRef.current = updated;
            setDoc(updated);
          }
        }
      } catch (cause: unknown) {
        if (cancelled) return;
        if (cause instanceof PasswordException) {
          setLoading(false);
          setPasswordNeeded({
            incorrect: cause.code === PasswordResponses.INCORRECT_PASSWORD,
          });
          return;
        }
        setLoading(false);
        setError(cause instanceof Error ? cause.message : "Unable to render PDF document.");
      }
    })();

    return () => {
      cancelled = true;
      abortController.abort();
      if (loadingTask && loadedDocRef.current?.loadingTask !== loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [props.src, identity, hasLoadData, effectiveReloadRevision, submittedPassword]);

  // Destroy the active PDF loading task + worker only when the viewer unmounts.
  useEffect(() => {
    return () => {
      const active = loadedDocRef.current;
      loadedDocRef.current = null;
      if (active) {
        void active.loadingTask.destroy();
      }
    };
  }, []);

  // Lazily extract page text when the user opens search.
  useEffect(() => {
    if (!searchOpen || !doc || pageTexts.size === doc.proxy.numPages) return;
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect -- Signal search text indexing while extracting text in the background.
    setIndexingSearch(true);

    void (async () => {
      const extracted = new Map<number, string>();
      const batchSize = 6;
      for (let start = 1; start <= doc.proxy.numPages; start += batchSize) {
        if (cancelled) return;
        const end = Math.min(doc.proxy.numPages, start + batchSize - 1);
        const batch = Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
        const entries = await Promise.all(
          batch.map(async (pageNum) => {
            const page = await doc.proxy.getPage(pageNum);
            const content = await page.getTextContent();
            const joined = content.items.map((item) => ("str" in item ? item.str : "")).join("");
            return [pageNum, joined] as const;
          }),
        );
        if (cancelled) return;
        for (const [pageNum, text] of entries) {
          extracted.set(pageNum, text);
        }
      }
      if (!cancelled) {
        setPageTexts(extracted);
        setIndexingSearch(false);
      }
    })();

    return () => {
      cancelled = true;
      setIndexingSearch(false);
    };
  }, [searchOpen, doc, pageTexts.size]);

  const pageCount = doc?.proxy.numPages ?? 0;
  const referencePage = doc?.pageDimensions[currentPage - 1] ?? doc?.pageDimensions[0] ?? null;

  const effectiveScale = useMemo(
    () =>
      resolveEffectiveScale({
        mode: zoomMode,
        customScale,
        referencePage,
        container: containerSize,
        rotation,
      }),
    [zoomMode, customScale, referencePage, containerSize, rotation],
  );

  const searchMatches = useMemo(
    () => (searchOpen ? findPdfTextMatches(pageTexts, searchQuery) : []),
    [searchOpen, pageTexts, searchQuery],
  );

  const safeMatchIndex =
    searchMatches.length === 0
      ? -1
      : Math.min(Math.max(0, activeMatchIndex), searchMatches.length - 1);
  const activeMatch = safeMatchIndex >= 0 ? (searchMatches[safeMatchIndex] ?? null) : null;

  const registerPageElement = useCallback((pageNumber: number, element: HTMLDivElement | null) => {
    if (element) {
      pageElementsRef.current.set(pageNumber, element);
    } else {
      pageElementsRef.current.delete(pageNumber);
    }
  }, []);

  const scrollToPage = useCallback(
    (targetPage: number, behavior: ScrollBehavior = "smooth") => {
      const clamped = clampPageNumber(targetPage, pageCount);
      setCurrentPage(clamped);
      const pageEl = pageElementsRef.current.get(clamped);
      if (pageEl && scrollEl) {
        const top = Math.max(0, pageEl.offsetTop - 20);
        scrollEl.scrollTo({ top, behavior });
      }
    },
    [pageCount, scrollEl],
  );

  const navigateToDestination = useCallback(
    (dest: string | ReadonlyArray<unknown>) => {
      if (!doc) return;
      void (async () => {
        try {
          const explicit = typeof dest === "string" ? await doc.proxy.getDestination(dest) : dest;
          if (!Array.isArray(explicit) || explicit.length === 0) return;
          const ref = explicit[0];
          if (typeof ref === "number") {
            scrollToPage(ref + 1);
            return;
          }
          if (ref !== null && typeof ref === "object") {
            const pageIndex = await doc.proxy.getPageIndex(
              ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0],
            );
            scrollToPage(pageIndex + 1);
          }
        } catch {
          // Ignore broken destinations in malformed PDFs.
        }
      })();
    },
    [doc, scrollToPage],
  );

  // When the active search match moves to another page, bring that page into view.
  useEffect(() => {
    if (!activeMatch || !scrollEl) return;
    const pageEl = pageElementsRef.current.get(activeMatch.pageNumber);
    if (!pageEl) return;
    const top = pageEl.offsetTop;
    const bottom = top + pageEl.offsetHeight;
    const viewTop = scrollEl.scrollTop;
    const viewBottom = viewTop + scrollEl.clientHeight;
    if (bottom < viewTop || top > viewBottom) {
      scrollToPage(activeMatch.pageNumber, "smooth");
    }
  }, [activeMatch, scrollEl, scrollToPage]);

  const handleScroll = useCallback(() => {
    if (!scrollEl) return;
    setReadingProgress(
      computeReadingProgress(scrollEl.scrollTop, scrollEl.scrollHeight, scrollEl.clientHeight),
    );
    const entries: Array<{ pageNumber: number; top: number; height: number }> = [];
    for (const [pageNumber, element] of pageElementsRef.current) {
      entries.push({
        pageNumber,
        top: element.offsetTop,
        height: element.offsetHeight,
      });
    }
    if (entries.length === 0) return;
    entries.sort((a, b) => a.pageNumber - b.pageNumber);
    const visiblePage = computeVisiblePageNumber(
      entries,
      scrollEl.scrollTop,
      scrollEl.clientHeight,
    );
    setCurrentPage(visiblePage);
  }, [scrollEl]);

  // Trackpad pinch-to-zoom (ctrlKey + wheel) inside the PDF canvas.
  useEffect(() => {
    if (!scrollEl) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.004);
      setZoomMode("custom");
      setCustomScale((current) =>
        clampZoom((zoomMode === "custom" ? current : effectiveScale) * factor),
      );
    };
    scrollEl.addEventListener("wheel", onWheel, { passive: false });
    return () => scrollEl.removeEventListener("wheel", onWheel);
  }, [effectiveScale, scrollEl, zoomMode]);

  const zoomIn = useCallback(() => {
    const next = stepZoom(effectiveScale, "in");
    setZoomMode("custom");
    setCustomScale(next);
  }, [effectiveScale]);

  const zoomOut = useCallback(() => {
    const next = stepZoom(effectiveScale, "out");
    setZoomMode("custom");
    setCustomScale(next);
  }, [effectiveScale]);

  const resetZoom = useCallback(() => {
    setZoomMode("fit-width");
  }, []);

  const triggerReload = useCallback(() => {
    setReloadCounter((count) => count + 1);
  }, []);

  useImperativeHandle(
    props.viewerRef,
    () => ({
      zoomIn,
      zoomOut,
      resetZoom,
      reload: triggerReload,
    }),
    [resetZoom, triggerReload, zoomIn, zoomOut],
  );

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchIndex(0);
    rootRef.current?.focus();
  }, []);

  const stepMatch = useCallback(
    (direction: "next" | "prev") => {
      setActiveMatchIndex((current) =>
        stepSearchMatchIndex(current, searchMatches.length, direction),
      );
    },
    [searchMatches.length],
  );

  const handleViewerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const isTextInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openSearch();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && (event.key === "=" || event.key === "+")) {
        event.preventDefault();
        zoomIn();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "-") {
        event.preventDefault();
        zoomOut();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "0") {
        event.preventDefault();
        setZoomMode("fit-width");
        return;
      }
      if (event.key === "Escape" && searchOpen) {
        event.preventDefault();
        closeSearch();
        return;
      }
      if (isTextInput) return;

      if (event.key === "ArrowRight" || event.key === "PageDown") {
        if (currentPage < pageCount) {
          event.preventDefault();
          scrollToPage(currentPage + 1);
        }
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        if (currentPage > 1) {
          event.preventDefault();
          scrollToPage(currentPage - 1);
        }
      }
    },
    [closeSearch, currentPage, openSearch, pageCount, scrollToPage, searchOpen, zoomIn, zoomOut],
  );

  const commitPageDraft = () => {
    if (pageDraft === null) return;
    const parsed = Number.parseInt(pageDraft, 10);
    setPageDraft(null);
    if (!Number.isNaN(parsed)) {
      scrollToPage(parsed);
    }
  };

  const handlePasswordSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmittedPassword(passwordDraft);
  };

  if (passwordNeeded) {
    return (
      <div data-pdf-slot="stage" className="flex min-h-0 flex-1 items-center justify-center p-6">
        <form
          onSubmit={handlePasswordSubmit}
          data-pdf-slot="dock"
          className="surface-glass flex w-full max-w-xs flex-col gap-3 rounded-2xl border border-border/60 p-5"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <LockIcon className="size-4" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">Protected PDF</p>
              <p className="truncate text-2xs text-muted-foreground">{props.title}</p>
            </div>
          </div>
          <Input
            nativeInput
            type="password"
            size="sm"
            placeholder="Enter password"
            aria-label="PDF password"
            value={passwordDraft}
            onChange={(event) => setPasswordDraft(event.currentTarget.value)}
            autoFocus
          />
          {passwordNeeded.incorrect ? (
            <p role="alert" className="text-2xs text-destructive">
              Incorrect password. Please try again.
            </p>
          ) : null}
          <Button type="submit" size="sm" disabled={passwordDraft.length === 0}>
            Unlock document
          </Button>
        </form>
      </div>
    );
  }

  if (error) {
    return (
      <FileSurfaceFailure
        message={`Unable to display PDF: ${error}`}
        onRetry={() => setReloadCounter((count) => count + 1)}
      />
    );
  }

  const zoomPercentLabel =
    zoomMode === "fit-width"
      ? "Fit"
      : zoomMode === "fit-page"
        ? "Page"
        : `${Math.round(effectiveScale * 100)}%`;

  const darkToggleLabel = darkPages
    ? "Switch to original paper (light pages)"
    : "Switch to dark ink pages";

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={handleViewerKeyDown}
      data-pdf-viewer="true"
      data-pdf-dark={darkPages ? "true" : "false"}
      aria-label={`PDF viewer: ${props.title}`}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
    >
      {/* Subtle top reading progress hairline for multi-page documents */}
      {pageCount > 1 ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2px] bg-transparent"
        >
          <div
            className="h-full bg-primary/65 transition-[width] duration-150 ease-out"
            style={{ width: `${Math.round(readingProgress * 100)}%` }}
          />
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {railOpen && doc ? (
          <PdfNavigationRail
            pdf={doc.proxy}
            pageDimensions={doc.pageDimensions}
            currentPage={currentPage}
            rotation={rotation}
            darkPages={darkPages}
            outline={doc.outline}
            onSelectPage={(page) => scrollToPage(page)}
            onNavigateDestination={navigateToDestination}
          />
        ) : null}

        <div
          data-pdf-slot="stage"
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {/* Floating frosted-glass search capsule */}
          {searchOpen && doc ? (
            <div
              role="search"
              aria-label="Find in PDF"
              data-pdf-slot="dock"
              className="surface-glass absolute top-3 right-3 z-20 flex items-center gap-1 rounded-xl border border-border/60 px-2 py-1"
            >
              <SearchIcon className="ml-1 size-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(event) => {
                  setSearchQuery(event.currentTarget.value);
                  setActiveMatchIndex(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    stepMatch(event.shiftKey ? "prev" : "next");
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    closeSearch();
                  }
                }}
                placeholder="Find in PDF…"
                aria-label="Search PDF text"
                className="h-6 w-40 bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground/70 outline-none"
              />
              <span className="min-w-[3.25rem] text-right font-mono text-3xs tabular-nums text-muted-foreground">
                {indexingSearch
                  ? "…"
                  : searchQuery.trim().length === 0
                    ? ""
                    : searchMatches.length === 0
                      ? "0 / 0"
                      : `${safeMatchIndex + 1} / ${searchMatches.length}`}
              </span>
              <DockActionButton
                label="Previous match"
                disabled={searchMatches.length === 0}
                onClick={() => stepMatch("prev")}
              >
                <ChevronUpIcon className="size-3.5" />
              </DockActionButton>
              <DockActionButton
                label="Next match"
                disabled={searchMatches.length === 0}
                onClick={() => stepMatch("next")}
              >
                <ChevronDownIcon className="size-3.5" />
              </DockActionButton>
              <DockActionButton label="Close search" onClick={closeSearch}>
                <XIcon className="size-3.5" />
              </DockActionButton>
            </div>
          ) : null}

          {/* Main scrollable page stage */}
          <div
            ref={setScrollEl}
            onScroll={handleScroll}
            className="min-h-0 flex-1 overflow-auto scroll-smooth"
          >
            {loading && !doc ? (
              <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 p-8 text-muted-foreground">
                <Spinner size="lg" />
                <span className="text-xs">Rendering document…</span>
              </div>
            ) : doc ? (
              <div className="mx-auto flex min-w-fit flex-col items-center gap-5 px-6 pt-6 pb-20">
                {doc.pageDimensions.map((dims, index) => {
                  const pageNumber = index + 1;
                  const activeMatchInPage =
                    activeMatch && activeMatch.pageNumber === pageNumber
                      ? activeMatch.matchIndexInPage
                      : -1;
                  return (
                    <PdfPageView
                      key={`${doc.src}:${pageNumber}`}
                      pdf={doc.proxy}
                      pageNumber={pageNumber}
                      baseDimensions={dims}
                      scale={effectiveScale}
                      rotation={rotation}
                      darkPages={darkPages}
                      searchQuery={searchOpen ? searchQuery : ""}
                      activeMatchInPage={activeMatchInPage}
                      scrollRoot={scrollEl}
                      registerPageElement={registerPageElement}
                      onNavigateDestination={navigateToDestination}
                    />
                  );
                })}
              </div>
            ) : null}
          </div>

          {/* Floating frosted-glass bottom control dock */}
          {doc ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-3">
              <div
                role="toolbar"
                aria-label="PDF controls"
                data-pdf-slot="dock"
                className="surface-glass pointer-events-auto flex max-w-full items-center gap-0.5 rounded-xl border border-border/60 px-1.5 py-1"
              >
                <DockActionButton
                  label={railOpen ? "Hide pages & outline" : "Show pages & outline"}
                  active={railOpen}
                  onClick={() => setRailOpen((open) => !open)}
                >
                  <PanelLeftIcon className="size-3.5" />
                </DockActionButton>

                <DockDivider />

                <DockActionButton
                  label="Previous page"
                  disabled={currentPage <= 1}
                  onClick={() => scrollToPage(currentPage - 1)}
                >
                  <ChevronLeftIcon className="size-3.5" />
                </DockActionButton>

                <div className="flex items-center gap-1 px-0.5 font-mono text-2xs tabular-nums text-muted-foreground">
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="Current page"
                    value={pageDraft ?? String(currentPage)}
                    onFocus={(event) => {
                      setPageDraft(String(currentPage));
                      event.currentTarget.select();
                    }}
                    onChange={(event) =>
                      setPageDraft(event.currentTarget.value.replace(/[^0-9]/g, ""))
                    }
                    onBlur={commitPageDraft}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        commitPageDraft();
                        event.currentTarget.blur();
                      } else if (event.key === "Escape") {
                        setPageDraft(null);
                        event.currentTarget.blur();
                      }
                    }}
                    className="h-5 w-8 rounded-md bg-foreground/5 text-center text-foreground outline-none transition-colors hover:bg-foreground/10 focus:bg-foreground/10 focus:ring-1 focus:ring-ring"
                  />
                  <span className="select-none opacity-65">/</span>
                  <span className="min-w-4 text-center select-none">{pageCount}</span>
                </div>

                <DockActionButton
                  label="Next page"
                  disabled={currentPage >= pageCount}
                  onClick={() => scrollToPage(currentPage + 1)}
                >
                  <ChevronRightIcon className="size-3.5" />
                </DockActionButton>

                <DockDivider />

                <DockActionButton label="Zoom out" onClick={zoomOut}>
                  <MinusIcon className="size-3.5" />
                </DockActionButton>

                <Popover open={zoomMenuOpen} onOpenChange={setZoomMenuOpen}>
                  <PopoverTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={`Zoom level ${Math.round(effectiveScale * 100)}%`}
                        className="min-w-11"
                      >
                        <span className="font-mono text-2xs tabular-nums">{zoomPercentLabel}</span>
                      </Button>
                    }
                  />
                  <PopoverPopup side="top" sideOffset={10} padding="compact" className="w-36">
                    <div className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setZoomMode("fit-width");
                          setZoomMenuOpen(false);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                      >
                        <span className="flex items-center gap-1.5">
                          <Maximize2Icon className="size-3 text-muted-foreground" />
                          Fit width
                        </span>
                        {zoomMode === "fit-width" ? (
                          <CheckIcon className="size-3 text-primary" />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setZoomMode("fit-page");
                          setZoomMenuOpen(false);
                        }}
                        className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                      >
                        <span>Fit page</span>
                        {zoomMode === "fit-page" ? (
                          <CheckIcon className="size-3 text-primary" />
                        ) : null}
                      </button>
                      <div className="my-1 h-px bg-border/60" />
                      {PDF_ZOOM_PRESETS.map((preset) => {
                        const selected =
                          zoomMode === "custom" && Math.abs(customScale - preset) < 0.01;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setZoomMode("custom");
                              setCustomScale(preset);
                              setZoomMenuOpen(false);
                            }}
                            className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 text-left font-mono text-xs tabular-nums text-foreground hover:bg-accent"
                          >
                            <span>{Math.round(preset * 100)}%</span>
                            {selected ? <CheckIcon className="size-3 text-primary" /> : null}
                          </button>
                        );
                      })}
                    </div>
                  </PopoverPopup>
                </Popover>

                <DockActionButton label="Zoom in" onClick={zoomIn}>
                  <PlusIcon className="size-3.5" />
                </DockActionButton>

                <DockDivider />

                <DockActionButton
                  label="Rotate clockwise"
                  onClick={() => setRotation((current) => normalizeRotation(current + 90))}
                >
                  <RotateCwIcon className="size-3.5" />
                </DockActionButton>

                <DockActionButton
                  label="Find in PDF (⌘F)"
                  active={searchOpen}
                  onClick={() => (searchOpen ? closeSearch() : openSearch())}
                >
                  <SearchIcon className="size-3.5" />
                </DockActionButton>

                <DockDivider />

                <DockActionButton
                  label={darkToggleLabel}
                  active={darkPages}
                  onClick={() =>
                    setPageAppearance((current) => togglePdfDarkPages(current, appAppearance))
                  }
                >
                  {darkPages ? <SunIcon className="size-3.5" /> : <MoonIcon className="size-3.5" />}
                </DockActionButton>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
