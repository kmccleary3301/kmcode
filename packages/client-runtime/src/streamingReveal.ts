export const REVEAL_INTERVAL_MS = 50;
const WORD_MS = 65;
const STREAM_LAG_MS = 600;
const FINISH_LAG_MS = 400;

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
function nameEnd(text: string, at: number): number {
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
  if (mark === "*" || mark === "_" || mark === "~") {
    const opened = runEnd(text, at);
    const opens =
      /\S/.test(text[opened] ?? " ") &&
      !/[\p{L}\p{N}]/u.test(text[at - 1] ?? " ") &&
      (mark !== "~" || opened - at === 2);
    if (!opens) return opened;
    const end = closingRunEnd(text, at, opened);
    if (end !== null) return end;
    return opened - at >= 2 && !text.includes("\n", at) ? Number.POSITIVE_INFINITY : opened;
  }
  return at + 1;
}

/** What a line, read up to `end`, stops in the middle of. */
function nameAt(text: string, start: number, end: number) {
  for (let from = start; from < end;) {
    const to = nameEnd(text, from);
    if (to > end) return { from, to };
    from = to;
  }
  return null;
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
          else if (newline === -1) tableHeadStart = start;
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

/** A transport chunk can stop in the middle of a word, or even a surrogate pair. */
export function streamingPrefix(text: string): string {
  let end = text.length;
  while (end > 0 && !/\s/u.test(text[end - 1]!)) end--;
  return holdIncompleteMarkdownTail(text.slice(0, end), true);
}

export interface StreamingRevealSnapshot {
  readonly text: string;
  readonly complete: boolean;
}

// Keep list marks with their content, a table heading with its rule, and code on whole lines.
// The space in an unchecked box is a word boundary too. Keep both halves with its label.
const MARKER = /^\s*(?:[-+*]|\d+[.)]|#{1,6}|>)(?:\s+\[(?:[ xX]\])?)?\s*$/u;
function wordEnds(text: string, visible: number): number[] {
  const ends: number[] = [];
  let fence: MarkdownFence | null = null;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    const inCode = fence !== null;
    fence = advanceMarkdownFence(text, start, end, fence);
    if (end <= visible) {
      start = end + 1;
      continue;
    }
    if (inCode || fence !== null || startsMarkdownTableLine(text, start, end)) {
      if (!inCode && isMarkdownTableDelimiter(text, start, end) && ends.length) {
        const previousEnd = ends.at(-1)!;
        if (startsMarkdownTableLine(text, text.lastIndexOf("\n", previousEnd - 1) + 1, previousEnd))
          ends.pop();
      }
      ends.push(end);
    } else {
      let first = start >= visible;
      for (let at = Math.max(start, visible); at < end;) {
        if (/\s/u.test(text[at]!)) {
          at++;
          continue;
        }
        while (at < end && !/\s/u.test(text[at]!)) {
          const next = nameEnd(text, at);
          at = next > end ? at + 1 : next;
        }
        if (first && at < end && MARKER.test(text.slice(start, at))) continue;
        ends.push(at);
        first = false;
      }
    }
    start = end + 1;
  }
  if (text.length > visible) ends[Math.max(0, ends.length - 1)] = text.length;
  return ends;
}

/** A batch keeps its pace to the end. Only new input or a finish can change it. */
export function createStreamingRevealController() {
  let target = "";
  let ends: number[] = [];
  let count = 0;
  let pace = WORD_MS;
  let credit = 0;
  let snapshot: StreamingRevealSnapshot = { text: "", complete: true };

  const read = () => {
    const end = ends[count - 1] ?? 0;
    snapshot = { text: target.slice(0, end), complete: count === ends.length };
    return snapshot;
  };
  return {
    get nextTickMs() {
      return Math.max(REVEAL_INTERVAL_MS, pace * (1 - credit));
    },
    get snapshot() {
      return snapshot;
    },
    updateTarget(next: string, finished = false, speed = 1) {
      if (target !== next) {
        const visible = snapshot.text;
        target = next;
        const appending = next.startsWith(visible);
        ends = wordEnds(next, appending ? visible.length : 0);
        count = 0;
        if (!appending) {
          let common = 0;
          while (common < visible.length && visible[common] === next[common]) common++;
          count = ends.findLastIndex((end) => end <= common) + 1;
          read();
        }
      }
      const remaining = ends.length - count;
      const lag = (finished ? FINISH_LAG_MS : STREAM_LAG_MS) / Math.sqrt(speed);
      const required = lag / Math.max(remaining, 1);
      const normal = WORD_MS / Math.sqrt(speed);
      // Ease back toward reading speed when the source slows, never brake at the last word.
      pace = Math.min(
        required,
        snapshot.complete ? normal : finished ? pace : pace + (normal - pace) / 4,
      );
      snapshot = { text: snapshot.text, complete: remaining === 0 };
      return snapshot;
    },
    tick(elapsedMs = REVEAL_INTERVAL_MS) {
      if (snapshot.complete) return snapshot;
      credit += elapsedMs / pace;
      const words = Math.floor(credit);
      if (!words) return snapshot;
      credit -= words;
      count = Math.min(count + words, ends.length);
      if (count === ends.length) credit = 0;
      return read();
    },
    seed(next: string) {
      target = next;
      ends = [];
      count = 0;
      credit = 0;
      snapshot = { text: next, complete: true };
      return snapshot;
    },
  };
}
