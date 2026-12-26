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

/** A longer run without its closing mark is a stray one, not a name still being typed. */
const HELD_NAME_LENGTH = 80;
const LINK = /!?\[[^[\]\n]*\]\((?:<[^>\n]*>|(?:[^\s()<]|\([^\s()]*\))*)(?:[ \t]+"[^"\n]*")?\)/y;
const LINK_LABEL = /!?\[[^[\]\n]*$/y;
const LINK_ADDRESS =
  /!?\[[^[\]\n]*\](?:\((?:<[^>\n]*>?|(?:[^\s()<]|\([^\s()]*\))*(?:\([^\s()]*)?)(?:[ \t]+(?:"[^"\n]*"?)?)?)?$/y;

function matchesAt(pattern: RegExp, text: string, at: number): boolean {
  pattern.lastIndex = at;
  return pattern.test(text);
}

const URL = /https?:\/\/[^\s<>"]*/y;
/** The renderer styles an unclosed mark by itself in a paragraph, but not in these lines. */
const MARKED_LINE = /[ \t]|(?:[-+*>]|#{1,6}|\d{1,9}[.)])[ \t]/y;

/** Where the run of one mark that starts here ends. */
function runEnd(text: string, at: number): number {
  let end = at + 1;
  while (text[end] === text[at]) end += 1;
  return end;
}

/** Where a run as long as the one from `at` to `opened` closes it on the same line, or null. */
function closingRunEnd(text: string, at: number, opened: number): number | null {
  for (let index = opened; index < text.length && text[index] !== "\n";) {
    if (text[index] !== text[at]) {
      index += 1;
      continue;
    }
    const end = runEnd(text, index);
    if (end - index === opened - at) return end;
    index = end;
  }
  return null;
}

/**
 * Where the code span, link or address that starts here ends: Infinity while the rest of it has yet
 * to arrive. For any other text, where to look next.
 */
function nameEnd(text: string, at: number, marked: boolean): number {
  const mark = text[at];
  if (mark === "\\") return at + 2;
  if (mark === "[" || (mark === "!" && text[at + 1] === "[")) {
    if (matchesAt(LINK, text, at)) return LINK.lastIndex;
    if (matchesAt(LINK_ADDRESS, text, at)) return Number.POSITIVE_INFINITY;
    return text.length - at <= HELD_NAME_LENGTH && matchesAt(LINK_LABEL, text, at)
      ? Number.POSITIVE_INFINITY
      : at + 1;
  }
  if (mark === "h" && matchesAt(URL, text, at)) return URL.lastIndex;
  if (mark === "`") {
    const opened = runEnd(text, at);
    const closed = closingRunEnd(text, at, opened);
    if (closed !== null) return closed;
    return text.length - at <= HELD_NAME_LENGTH && !text.includes("\n", at)
      ? Number.POSITIVE_INFINITY
      : opened;
  }
  if (marked && (mark === "*" || mark === "_" || mark === "~")) {
    const opened = runEnd(text, at);
    const opens =
      /\S/.test(text[opened] ?? " ") &&
      !/[\p{L}\p{N}]/u.test(text[at - 1] ?? " ") &&
      (mark !== "~" || opened - at === 2);
    return (opens ? closingRunEnd(text, at, opened) : null) ?? opened;
  }
  return at + 1;
}

/** What a line, read up to `end`, stops in the middle of. */
function nameAt(text: string, start: number, end: number, marked = false) {
  for (let from = start; from < end;) {
    const to = nameEnd(text, from, marked);
    if (to > end) return { from, to };
    from = to;
  }
  return null;
}

/**
 * Where the name or table that `end` stops in the middle of is whole. Typing a name out shows its
 * marks, or stops the text for as long as an address nobody sees takes. A table typed out moves its
 * columns with every cell.
 */
function wholeEnd(text: string, end: number): number {
  const lineStart = text.lastIndexOf("\n", end - 1) + 1;
  let whole = end;
  for (let start = lineStart; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const lineEnd = newline === -1 ? text.length : newline;
    if (!startsMarkdownTableLine(text, start, lineEnd)) break;
    whole = Math.max(end, lineEnd);
    start = lineEnd + 1;
  }
  if (whole === end)
    whole = nameAt(text, lineStart, end, matchesAt(MARKED_LINE, text, lineStart))?.to ?? end;
  if (whole === end || whole > text.length) return end;
  let fence: MarkdownFence | null = null;
  for (let start = 0; start < lineStart;) {
    const newline = text.indexOf("\n", start);
    fence = advanceMarkdownFence(text, start, newline, fence);
    start = newline + 1;
  }
  return fence === null ? whole : end;
}

export function holdIncompleteMarkdownTail(text: string, streaming: boolean): string {
  if (!streaming || text.length === 0) return text;

  let fence: MarkdownFence | null = null;
  let tableHeadStart: number | null = null;
  let tableActive = false;
  let emptyListStart: number | null = null;
  let nameStart: number | null = null;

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
        if (newline === -1) nameStart = nameAt(text, start, end)?.from ?? null;
        if (isEmptyListMarker(text, start, nameStart ?? end)) {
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

    if (newline === -1) break;
    start = newline + 1;
  }

  const holdStart = Math.min(
    tableHeadStart ?? text.length,
    emptyListStart ?? text.length,
    nameStart ?? text.length,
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
      if (!cancelled && visibleCount < boundaries.length) {
        visibleCount = Math.min(
          boundaries.length,
          visibleCount + revealGraphemeCatchUp(boundaries.length - visibleCount),
        );
        const end = wholeEnd(target, boundaries[visibleCount - 1] ?? 0);
        while ((boundaries[visibleCount - 1] ?? end) < end) visibleCount += 1;
      }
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
