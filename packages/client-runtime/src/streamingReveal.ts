import { graphemeCutIndex, trimCutPrefix } from "@t3tools/shared/String";

const REVEAL_INTERVAL_MS = 1000 / 30;
const MIN_CATCH_UP_GRAPHEMES = 3;
const MAX_REVEAL_BACKLOG = 8;
function graphemeStartIndex(characters: readonly string[], end: number): number {
  let start = graphemeCutIndex(characters, end);
  while (start > 0) {
    const previous = characters[start - 1] ?? "";
    if (previous.trimEnd() !== previous) break;
    if (trimCutPrefix(previous, characters[start] ?? "").length === previous.length) break;
    start -= 1;
  }
  return start;
}

function appendGraphemeBoundaries(text: string, offset: number, boundaries: number[]): void {
  const characters = Array.from(text);
  const codeUnitEnds = [0];
  let codeUnitOffset = 0;
  for (const character of characters) {
    codeUnitOffset += character.length;
    codeUnitEnds.push(codeUnitOffset);
  }

  const firstNewBoundary = boundaries.length;
  let end = characters.length;
  while (end > 0) {
    boundaries.push(offset + (codeUnitEnds[end] ?? 0));
    end = graphemeStartIndex(characters, end - 1);
  }
  for (let left = firstNewBoundary, right = boundaries.length - 1; left < right; left++, right--) {
    const previous = boundaries[left] ?? 0;
    boundaries[left] = boundaries[right] ?? 0;
    boundaries[right] = previous;
  }
}

export function revealGraphemeCatchUp(backlog: number): number {
  return Math.max(MIN_CATCH_UP_GRAPHEMES, Math.ceil(Math.max(0, backlog) / MAX_REVEAL_BACKLOG));
}

export function revealGraphemePrefix(text: string, graphemeCount: number): string {
  if (graphemeCount <= 0 || text.length === 0) return "";
  const boundaries: number[] = [];
  appendGraphemeBoundaries(text, 0, boundaries);
  return text.slice(0, boundaries[Math.ceil(graphemeCount) - 1] ?? text.length);
}

interface MarkdownFence {
  readonly marker: "`" | "~";
  readonly length: number;
}

function isMarkdownWhitespace(text: string, index: number): boolean {
  return text[index] === " " || text[index] === "\t" || text[index] === "\r";
}

function advanceMarkdownFence(
  text: string,
  start: number,
  end: number,
  fence: MarkdownFence | null,
): MarkdownFence | null {
  let markerStart = start;
  while (markerStart < end && text[markerStart] === " " && markerStart - start < 4) {
    markerStart += 1;
  }
  if (markerStart - start > 3 || markerStart >= end) return fence;

  const marker = text[markerStart];
  if (marker !== "`" && marker !== "~") return fence;
  let markerEnd = markerStart;
  while (markerEnd < end && text[markerEnd] === marker) markerEnd += 1;
  const length = markerEnd - markerStart;
  if (length < 3) return fence;

  if (fence !== null) {
    if (marker !== fence.marker || length < fence.length) return fence;
    while (markerEnd < end && isMarkdownWhitespace(text, markerEnd)) markerEnd += 1;
    return markerEnd === end ? null : fence;
  }

  if (marker === "`") {
    for (let index = markerEnd; index < end; index += 1) {
      if (text[index] === "`") return null;
    }
  }
  return { marker, length };
}

function isBlankMarkdownLine(text: string, start: number, end: number): boolean {
  for (let index = start; index < end; index += 1) {
    if (!isMarkdownWhitespace(text, index)) return false;
  }
  return true;
}

function isEmptyListMarker(text: string, start: number, end: number): boolean {
  let index = start;
  while (index < end && isMarkdownWhitespace(text, index)) index += 1;
  if (index === end) return false;

  const marker = text[index];
  if (marker === "-" || marker === "+" || marker === "*") {
    index += 1;
  } else {
    const digitsStart = index;
    while (index < end) {
      const code = text.charCodeAt(index);
      if (code < 48 || code > 57) break;
      index += 1;
    }
    if (index === digitsStart || (text[index] !== "." && text[index] !== ")")) return false;
    index += 1;
  }

  if (index < end && !isMarkdownWhitespace(text, index)) return false;
  while (index < end && isMarkdownWhitespace(text, index)) index += 1;
  if (
    text[index] === "[" &&
    (text[index + 1] === " " || text[index + 1] === "x" || text[index + 1] === "X") &&
    text[index + 2] === "]"
  ) {
    index += 3;
    while (index < end && isMarkdownWhitespace(text, index)) index += 1;
  }
  // "- **" and "- `" draw as a bare marker as well.
  while (index < end && "*_`~[".includes(text[index]!)) index += 1;
  return index === end;
}

function startsMarkdownTableLine(text: string, start: number, end: number): boolean {
  let index = start;
  while (index < end && text[index] === " " && index - start < 4) index += 1;
  return index - start <= 3 && text[index] === "|";
}

function isMarkdownTableDelimiter(text: string, start: number, end: number): boolean {
  return /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/u.test(text.slice(start, end));
}

function couldBeMarkdownTableDelimiter(text: string, start: number, end: number): boolean {
  for (let index = start; index < end; index += 1) {
    const character = text[index];
    if (
      character !== " " &&
      character !== "\t" &&
      character !== "\r" &&
      character !== "|" &&
      character !== ":" &&
      character !== "-"
    ) {
      return false;
    }
  }
  return true;
}

function containsMarkdownPipe(text: string, start: number, end: number): boolean {
  for (let index = start; index < end; index += 1) {
    if (text[index] === "|") return true;
  }
  return false;
}

/** A longer run without its closing mark is a stray backtick, not a name still being typed. */
const HELD_CODE_LENGTH = 80;

/** Where an inline code span starts that the line has not closed yet. */
function openCodeSpan(text: string, start: number): number | null {
  let open: { readonly at: number; readonly marks: number } | null = null;
  for (let index = start; index < text.length;) {
    if (open === null && text[index] === "\\") {
      index += 2;
      continue;
    }
    if (text[index] !== "`") {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (text[end] === "`") end += 1;
    const marks = end - index;
    if (open === null) open = { at: index, marks };
    else if (open.marks === marks) open = null;
    index = end;
  }
  return open !== null && text.length - open.at <= HELD_CODE_LENGTH ? open.at : null;
}

export function holdIncompleteMarkdownTail(text: string, streaming: boolean): string {
  if (!streaming || text.length === 0) return text;

  let fence: MarkdownFence | null = null;
  let tableHeadStart: number | null = null;
  let tableActive = false;
  let emptyListStart: number | null = null;
  let codeStart: number | null = null;

  for (let start = 0; start <= text.length;) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    if (fence !== null) {
      fence = advanceMarkdownFence(text, start, end, fence);
      tableHeadStart = null;
      tableActive = false;
      emptyListStart = null;
    } else {
      const nextFence = advanceMarkdownFence(text, start, end, null);
      if (nextFence !== null) {
        fence = nextFence;
        tableHeadStart = null;
        tableActive = false;
        emptyListStart = null;
      } else if (isBlankMarkdownLine(text, start, end)) {
        if (newline !== -1) {
          tableHeadStart = null;
          tableActive = false;
        }
      } else {
        if (isEmptyListMarker(text, start, end)) {
          emptyListStart ??= start;
        } else {
          emptyListStart = null;
        }

        if (tableActive) {
          if (!containsMarkdownPipe(text, start, end)) tableActive = false;
        } else if (tableHeadStart !== null) {
          // Until its line ends, "| --- |" can still lack columns the head has.
          if (newline !== -1 && isMarkdownTableDelimiter(text, start, end)) {
            tableHeadStart = null;
            tableActive = true;
          } else if (newline !== -1 || !couldBeMarkdownTableDelimiter(text, start, end)) {
            tableHeadStart = null;
          }
        } else if (startsMarkdownTableLine(text, start, end)) {
          tableHeadStart = start;
        }
      }
    }

    if (newline === -1) {
      if (fence === null) codeStart = openCodeSpan(text, start);
      break;
    }
    start = newline + 1;
  }

  const holdStart = Math.min(
    tableHeadStart ?? text.length,
    emptyListStart ?? text.length,
    codeStart ?? text.length,
  );
  return holdStart === text.length ? text : text.slice(0, holdStart);
}

export interface StreamingRevealSnapshot {
  readonly text: string;
  readonly complete: boolean;
}

export interface StreamingRevealController {
  readonly snapshot: StreamingRevealSnapshot;
  updateTarget(target: string): StreamingRevealSnapshot;
  tick(): StreamingRevealSnapshot;
  complete(target?: string): StreamingRevealSnapshot;
  cancel(): void;
  reset(): void;
}

/** Reconcile authoritative snapshots; only re-segment the last cluster and appended suffix. */
export function createStreamingRevealController(): StreamingRevealController {
  let target = "";
  const boundaries: number[] = [];
  let visibleCount = 0;
  let cancelled = false;
  let snapshot: StreamingRevealSnapshot = { text: "", complete: true };

  const read = (): StreamingRevealSnapshot => {
    const end = boundaries[visibleCount - 1] ?? 0;
    const complete = visibleCount >= boundaries.length;
    if (end !== snapshot.text.length) snapshot = { text: target.slice(0, end), complete };
    else if (complete !== snapshot.complete) snapshot = { text: snapshot.text, complete };
    return snapshot;
  };

  const reconcile = (nextTarget: string): void => {
    cancelled = false;
    if (nextTarget === target) return;
    let commonVisibleEnd = boundaries[visibleCount - 1] ?? 0;
    let offset = 0;
    if (nextTarget.startsWith(target)) {
      offset = boundaries[boundaries.length - 2] ?? 0;
      if (boundaries.length > 0) boundaries.pop();
    } else {
      let common = 0;
      while (common < commonVisibleEnd && target[common] === nextTarget[common]) common++;
      commonVisibleEnd = common;
      boundaries.length = 0;
    }
    appendGraphemeBoundaries(nextTarget.slice(offset), offset, boundaries);
    target = nextTarget;
    visibleCount = Math.min(visibleCount, boundaries.length);
    while (visibleCount > 0 && (boundaries[visibleCount - 1] ?? 0) > commonVisibleEnd)
      visibleCount--;
    read();
  };

  return {
    get snapshot() {
      return read();
    },
    updateTarget(nextTarget) {
      reconcile(nextTarget);
      return read();
    },
    tick() {
      if (!cancelled)
        visibleCount = Math.min(
          boundaries.length,
          visibleCount + revealGraphemeCatchUp(boundaries.length - visibleCount),
        );
      return read();
    },
    complete(nextTarget = target) {
      reconcile(nextTarget);
      visibleCount = boundaries.length;
      return read();
    },
    cancel() {
      cancelled = true;
    },
    reset() {
      target = "";
      boundaries.length = 0;
      visibleCount = 0;
      cancelled = false;
      snapshot = { text: "", complete: true };
    },
  };
}

export { REVEAL_INTERVAL_MS };
