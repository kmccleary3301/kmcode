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
