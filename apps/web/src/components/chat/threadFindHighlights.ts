import { findThreadFindOccurrences, THREAD_FIND_BLOCK_TAGS } from "@t3tools/shared/paletteSearch";
import { useEffect, useLayoutEffect, useRef } from "react";
import { isElementOfAnyWindow } from "../../lib/ownerWindow";

const THREAD_FIND_HIGHLIGHT_NAME = "t3-thread-find";
const THREAD_FIND_ACTIVE_HIGHLIGHT_NAME = "t3-thread-find-active";

const THREAD_FIND_TEXT_SELECTOR = "[data-thread-find-text]";
const THREAD_FIND_IGNORE_SELECTOR = "[data-thread-find-ignore]";

interface ThreadFindRange {
  readonly rowId: string;
  readonly occurrence: number;
  readonly range: Range;
}

interface FindRunNode {
  readonly node: Node;
  readonly start: number;
  readonly end: number;
  /** The DOM offset of each character of the node's shown text, when the two differ in length. */
  readonly domOffsets: readonly number[] | null;
}

/** A stretch of shown text that a phrase can match inside, with the text nodes that hold it. */
export interface FindRun {
  readonly text: string;
  readonly nodes: readonly FindRunNode[];
}

const COLLAPSIBLE_SPACE = /[ \t\n\r\f]/;

// Spaces collapse unless white-space preserves them; a detached element has no style and collapses.
const collapsesSpaces = (element: Element | null) =>
  element !== null &&
  !/^(pre|pre-wrap|break-spaces)$/.test(
    element.ownerDocument.defaultView?.getComputedStyle(element).whiteSpace ?? "",
  );

// A text node's shown text: line breaks read as spaces, and collapsed space runs as one space.
function shownText(value: string, collapse: boolean, afterSpace: boolean) {
  let text = "";
  const domOffsets: number[] = [];
  let space = afterSpace;
  for (let index = 0; index < value.length; index++) {
    const domOffset = index;
    let char = value[index]!;
    if (char === "\r" && value[index + 1] === "\n") {
      index++;
      char = "\n";
    }
    if (collapse && COLLAPSIBLE_SPACE.test(char)) {
      if (space) continue;
      space = true;
      char = " ";
    } else {
      space = false;
      if (char === "\n") char = " ";
    }
    text += char;
    domOffsets.push(domOffset);
  }
  domOffsets.push(value.length);
  return { text, domOffsets: text.length === value.length ? null : domOffsets };
}

/**
 * One element's shown text as runs. A phrase can cross inline elements but not blocks.
 * `collapseSpaces` reads whitespace runs as the one space the browser shows.
 */
export function collectFindRuns(scope: Element, collapseSpaces = false): FindRun[] {
  const runs: FindRun[] = [];
  let text = "";
  let nodes: FindRunNode[] = [];
  const flush = () => {
    if (text.length > 0) runs.push({ text, nodes });
    text = "";
    nodes = [];
  };
  const visit = (node: Node, inPre = false) => {
    const element = isElementOfAnyWindow(node) ? node : null;
    if (element?.matches("svg")) return;
    if (element?.matches(`${THREAD_FIND_IGNORE_SELECTOR}, [role="toolbar"]`)) {
      flush();
      return;
    }
    const tag = element?.tagName.toLowerCase() ?? "";
    const block = THREAD_FIND_BLOCK_TAGS.has(tag);
    if (block) flush();
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? "";
      const start = text.length;
      const afterSpace = text.endsWith(" ");
      const collapse =
        collapseSpaces &&
        !inPre &&
        (/[\t\r\f]|[ \n]{2}/.test(value) ||
          (afterSpace && COLLAPSIBLE_SPACE.test(value[0] ?? ""))) &&
        collapsesSpaces(node.parentElement);
      if (inPre || (!collapse && !value.includes("\r\n"))) {
        text += inPre ? value : value.replace(/\n/g, " ");
        nodes.push({ node, start, end: text.length, domOffsets: null });
      } else {
        const shown = shownText(value, collapse, afterSpace);
        text += shown.text;
        nodes.push({ node, start, end: text.length, domOffsets: shown.domOffsets });
      }
    }
    for (const child of node.childNodes) visit(child, inPre || tag === "pre");
    if (block) flush();
  };
  visit(scope);
  flush();
  return runs;
}

/** Builds a DOM Range for a match inside a FindRun, translating shown offsets back to DOM offsets. */
export function findRunRange(run: FindRun, offset: number, length: number): Range | null {
  const { nodes } = run;
  const nodeAt = (position: number, from: number, inclusiveEnd: boolean) => {
    let low = from;
    let high = nodes.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      const nodeEnd = nodes[mid]!.end;
      if (inclusiveEnd ? nodeEnd < position : nodeEnd <= position) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const startIndex = nodeAt(offset, 0, false);
  const start = nodes[startIndex];
  const end = nodes[nodeAt(offset + length, startIndex, true)];
  if (!start || !end) return null;
  const domOffset = (entry: FindRunNode, position: number) =>
    entry.domOffsets?.[position - entry.start] ?? position - entry.start;
  const ownerDocument = start.node.ownerDocument;
  if (!ownerDocument) return null;
  const range = ownerDocument.createRange();
  range.setStart(start.node, domOffset(start, offset));
  range.setEnd(end.node, domOffset(end, offset + length));
  return range;
}

/** Collects visible occurrences without modifying rendered markdown. */
export function collectThreadFindRanges(container: Element, query: string): ThreadFindRange[] {
  if (query.length === 0) return [];

  const ranges: ThreadFindRange[] = [];
  const occurrenceByRowId = new Map<string, number>();

  for (const scope of container.querySelectorAll(THREAD_FIND_TEXT_SELECTOR)) {
    if (scope.parentElement?.closest(THREAD_FIND_TEXT_SELECTOR)) continue;
    const rowId = scope.closest("[data-timeline-row-id]")?.getAttribute("data-timeline-row-id");
    if (!rowId) continue;

    for (const run of collectFindRuns(scope)) {
      for (const offset of findThreadFindOccurrences(run.text, query)) {
        const range = findRunRange(run, offset, query.length);
        if (!range) continue;
        const occurrence = occurrenceByRowId.get(rowId) ?? 0;
        ranges.push({ rowId, occurrence, range });
        occurrenceByRowId.set(rowId, occurrence + 1);
      }
    }
  }
  return ranges;
}

/** Ancestors that hide (`hidden`) or clip (`data-thread-find-fold`) text until find opens them. */
const FOLD_SELECTOR = "[hidden], [data-thread-find-fold]";

/** Folds around the range that currently keep it out of sight, innermost first. */
function foldsHiding(range: Range, container: HTMLElement): Element[] {
  const folds: Element[] = [];
  for (
    let fold = range.startContainer.parentElement?.closest(FOLD_SELECTOR);
    fold && container.contains(fold);
    fold = fold.parentElement?.closest(FOLD_SELECTOR)
  ) {
    // A clipped body still shows its first lines; only text past the cutoff is folded.
    if (
      fold.hasAttribute("hidden") ||
      range.getBoundingClientRect().bottom > fold.getBoundingClientRect().bottom
    )
      folds.push(fold);
  }
  return folds;
}

/** Dispatches `beforematch` on each fold hiding the range; returns whether any existed. */
export function revealFolded(range: Range, container: HTMLElement): boolean {
  const folds = foldsHiding(range, container);
  const EventConstructor = container.ownerDocument.defaultView?.Event;
  if (EventConstructor) {
    for (const fold of folds) fold.dispatchEvent(new EventConstructor("beforematch"));
  }
  return folds.length > 0;
}

function affectsSearchableText(record: MutationRecord): boolean {
  if (record.type === "attributes") return true;
  const target = isElementOfAnyWindow(record.target) ? record.target : record.target.parentElement;
  if (target?.closest(THREAD_FIND_TEXT_SELECTOR)) return true;
  // Rows mounting or unmounting add or remove whole searchable scopes.
  const touchesScope = (node: Node) =>
    isElementOfAnyWindow(node) &&
    (node.matches(THREAD_FIND_TEXT_SELECTOR) ||
      node.querySelector(THREAD_FIND_TEXT_SELECTOR) !== null);
  return [...record.addedNodes, ...record.removedNodes].some(touchesScope);
}

export function useThreadFindHighlights(input: {
  readonly container: HTMLElement | null;
  readonly query: string;
  readonly activeRowId: string | null;
  readonly activeOccurrence: number;
  readonly onActiveRange: (range: Range | null) => void;
}): void {
  const { container, query, activeRowId, activeOccurrence, onActiveRange } = input;

  const rangesRef = useRef<readonly ThreadFindRange[]>([]);
  const paintRef = useRef<ReturnType<typeof makeThreadFindHighlightPainter> | null>(null);
  const selectionRef = useRef({ activeRowId, activeOccurrence, onActiveRange });
  useLayoutEffect(() => {
    selectionRef.current = { activeRowId, activeOccurrence, onActiveRange };
  }, [activeRowId, activeOccurrence, onActiveRange]);

  useEffect(() => {
    const ownerWindow = container?.ownerDocument.defaultView ?? null;
    const highlights = ownerWindow?.CSS?.highlights;
    const HighlightConstructor = ownerWindow
      ? (ownerWindow as Window & { Highlight?: typeof Highlight }).Highlight
      : undefined;
    if (!ownerWindow || !highlights || !HighlightConstructor) {
      selectionRef.current.onActiveRange(null);
      return;
    }
    const clearHighlights = () => {
      highlights.delete(THREAD_FIND_HIGHLIGHT_NAME);
      highlights.delete(THREAD_FIND_ACTIVE_HIGHLIGHT_NAME);
    };
    rangesRef.current = [];
    if (!container || query.length === 0) {
      selectionRef.current.onActiveRange(null);
      clearHighlights();
      return;
    }

    // Selection changes reuse ranges. Only changed or newly mounted rows
    // need their text walked again; removed rows release their DOM references.
    const cache = new Map<Element, readonly ThreadFindRange[]>();
    const paint = makeThreadFindHighlightPainter(container, highlights, HighlightConstructor);
    paintRef.current = paint;
    const repaint = () => {
      const rows = new Set(container.querySelectorAll("[data-timeline-row-id]"));
      const ranges: ThreadFindRange[] = [];
      for (const row of rows) {
        let matches = cache.get(row);
        if (
          !matches ||
          matches.some(
            ({ range }) => !row.contains(range.startContainer) || !row.contains(range.endContainer),
          )
        ) {
          matches = collectThreadFindRanges(row, query);
          cache.set(row, matches);
        }
        ranges.push(...matches);
      }
      for (const row of cache.keys()) if (!rows.has(row)) cache.delete(row);
      rangesRef.current = ranges;
      paint(ranges, selectionRef.current);
    };
    let frame: number | null = null;
    const observer = new ownerWindow.MutationObserver((mutations) => {
      // Timers and status chrome tick every second; only searchable text and folds matter.
      const relevant = mutations.filter(affectsSearchableText);
      if (relevant.length === 0) return;
      for (const mutation of relevant) {
        const target = isElementOfAnyWindow(mutation.target)
          ? mutation.target
          : mutation.target.parentElement;
        const row = target?.closest("[data-timeline-row-id]");
        if (row) cache.delete(row);
      }
      if (frame !== null) return;
      frame = ownerWindow.requestAnimationFrame(() => {
        frame = null;
        repaint();
      });
    });
    observer.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "data-wrap",
        "hidden",
        "data-thread-find-fold",
        "data-timeline-row-id",
        "data-thread-find-text",
        "data-thread-find-ignore",
      ],
    });
    // Revealing the first match can synchronously mount or recycle list rows.
    repaint();
    return () => {
      observer.disconnect();
      if (frame !== null) ownerWindow.cancelAnimationFrame(frame);
      cache.clear();
      paintRef.current = null;
      rangesRef.current = [];
      clearHighlights();
    };
  }, [container, query]);

  useEffect(() => {
    paintRef.current?.(rangesRef.current, { activeRowId, activeOccurrence, onActiveRange });
  }, [activeOccurrence, activeRowId, onActiveRange]);
}

/** Selection changes touch only the old and new match; layout checks run once per DOM scan. */
function makeThreadFindHighlightPainter(
  container: HTMLElement,
  highlights: NonNullable<typeof CSS.highlights>,
  HighlightConstructor: typeof Highlight,
) {
  let previousRanges: readonly ThreadFindRange[] | null = null;
  const rangesByRow = new Map<string, Range[]>();
  const inactive = new HighlightConstructor();
  const active = new HighlightConstructor();
  let previousActive: Range | null = null;
  highlights.set(THREAD_FIND_HIGHLIGHT_NAME, inactive);
  highlights.set(THREAD_FIND_ACTIVE_HIGHLIGHT_NAME, active);
  return (
    ranges: readonly ThreadFindRange[],
    selection: Pick<
      Parameters<typeof useThreadFindHighlights>[0],
      "activeRowId" | "activeOccurrence" | "onActiveRange"
    >,
  ) => {
    if (previousRanges !== ranges) {
      previousRanges = ranges;
      previousActive = null;
      rangesByRow.clear();
      inactive.clear();
      for (const match of ranges) {
        const row = rangesByRow.get(match.rowId) ?? [];
        row[match.occurrence] = match.range;
        rangesByRow.set(match.rowId, row);
        if (foldsHiding(match.range, container).length === 0) inactive.add(match.range);
      }
    }
    if (previousActive && foldsHiding(previousActive, container).length === 0)
      inactive.add(previousActive);
    const selected =
      selection.activeRowId === null
        ? null
        : (rangesByRow.get(selection.activeRowId)?.[selection.activeOccurrence] ?? null);
    active.clear();
    if (selected) inactive.delete(selected);
    previousActive = selected;
    if (selected && revealFolded(selected, container)) {
      selection.onActiveRange(null);
    } else {
      if (selected) active.add(selected);
      selection.onActiveRange(selected);
    }
  };
}
