export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** One word, punctuation mark or chip, and where it stands in the element that holds it. */
export interface PlacedWord {
  readonly text: string;
  readonly box: Box;
  /** The type it is set in. Color is left out: the bubble tints its own text. */
  readonly face: string;
  /** Scrolled out of view, folded away, or broken over two lines. */
  readonly unseen: boolean;
}

/** Neighboring words that keep their arrangement between the draft and the bubble. */
export interface WordRun {
  readonly from: Box;
  readonly to: Box;
  /** Set in the same type at the same size, so the bubble's copy can stand in for the draft's. */
  readonly alike: boolean;
}

export interface WordMatch {
  readonly runs: readonly WordRun[];
  /** Only the bubble shows these. */
  readonly arriving: readonly Box[];
  /** Only the draft shows these: Markdown markers, mostly. */
  readonly leaving: readonly Box[];
}

const LONGEST = 2400;
const LOOK_AHEAD = 60;
const TOKEN = /[\p{L}\p{N}\p{M}]+|[^\s\p{L}\p{N}\p{M}]/gu;
const MARKUP = /^[*_~`#>[\]()+\\-]$/;
const CHIP =
  '[data-slot="context-chip"], [data-composer-citation-chip], .chat-markdown-file-link, .katex, img';
const HIDDEN = '.sr-only, [hidden], svg, button:not([data-slot="context-chip"])';

// A thread in its own window has that window's classes, so instanceof would miss its nodes.
const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE;
const isElement = (node: Node): node is HTMLElement => node.nodeType === Node.ELEMENT_NODE;

export function offsetBox(box: Box, x: number, y: number): Box {
  return { left: box.left + x, top: box.top + y, right: box.right + x, bottom: box.bottom + y };
}

function union(a: Box, b: Box): Box {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

const height = (box: Box) => box.bottom - box.top;
const sameLine = (a: Box, b: Box) =>
  Math.abs((a.top + a.bottom - b.top - b.bottom) / 2) < Math.min(height(a), height(b)) / 2;

/** Places the words of `root` relative to `origin`; those outside `view` are unseen. */
export function placeWords(root: HTMLElement, view: Box, origin: Box = view): PlacedWord[] {
  if ((root.textContent?.length ?? 0) > LONGEST) return [];
  const words: PlacedWord[] = [];
  const faces = new Map<Element, string>();
  const faceOf = (element: Element) => {
    let face = faces.get(element);
    if (face === undefined) {
      const style = getComputedStyle(element);
      face = `${style.font} ${style.fontVariationSettings} ${style.letterSpacing}`;
      faces.set(element, face);
    }
    return face;
  };
  let marker: number | undefined;
  const add = (text: string, rects: DOMRectList, face: string) => {
    const box = rects[0];
    if (!box?.width) return;
    const placed = offsetBox(box, -origin.left, -origin.top);
    words.push({
      text,
      face,
      box: marker === undefined ? placed : { ...placed, left: marker - origin.left },
      unseen: rects.length > 1 || box.top < view.top - 2 || box.bottom > view.bottom + 2,
    });
    marker = undefined;
  };
  const range = root.ownerDocument.createRange();
  const visit = (node: Node) => {
    if (isText(node)) {
      if (!node.parentElement) return;
      for (const match of node.data.matchAll(TOKEN)) {
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        add(match[0], range.getClientRects(), faceOf(node.parentElement));
      }
      return;
    }
    if (!isElement(node) || node.matches(HIDDEN)) return;
    // Chips and inline code travel whole, with their fill.
    if (node.matches(CHIP) || (node.matches(":not(pre) > code") && !node.firstElementChild)) {
      add(node.textContent?.trim() || "chip", node.getClientRects(), faceOf(node));
      return;
    }
    // A bullet or number travels with the first word of its item.
    if (node.matches("li")) marker = node.parentElement?.getBoundingClientRect().left;
    for (const child of node.childNodes) visit(child);
  };
  visit(root);
  return words;
}

/** Pairs the words of a draft with those of the bubble it became. Both are in reading order. */
export function matchWords(draft: readonly PlacedWord[], bubble: readonly PlacedWord[]): WordMatch {
  const runs: WordRun[] = [];
  const arriving: Box[] = [];
  const taken = new Set<number>();
  let read = 0;
  let last: { readonly from: number; readonly to: number } | undefined;
  bubble.forEach((word, to) => {
    let from = read;
    while (from < draft.length && draft[from]!.text !== word.text && MARKUP.test(draft[from]!.text))
      from++;
    if (draft[from]?.text !== word.text) {
      from = draft.findIndex(
        (candidate, index) =>
          index >= read && index <= read + LOOK_AHEAD && candidate.text === word.text,
      );
    }
    const source = draft[from];
    if (source) read = from + 1;
    if (word.unseen) return;
    if (!source || source.unseen) {
      arriving.push(word.box);
      return;
    }
    taken.add(from);
    const alike =
      source.face === word.face &&
      Math.abs(source.box.right - source.box.left - (word.box.right - word.box.left)) < 0.75;
    const run = runs.at(-1);
    if (
      run &&
      last?.from === from - 1 &&
      last.to === to - 1 &&
      run.alike === alike &&
      sameLine(run.from, source.box) &&
      sameLine(run.to, word.box) &&
      (!alike || Math.abs(source.box.left - word.box.left - (run.from.left - run.to.left)) < 0.75)
    ) {
      runs[runs.length - 1] = {
        from: union(run.from, source.box),
        to: union(run.to, word.box),
        alike,
      };
    } else {
      runs.push({ from: source.box, to: word.box, alike });
    }
    last = { from, to };
  });
  return {
    runs,
    arriving,
    leaving: draft.flatMap((word, index) => (taken.has(index) || word.unseen ? [] : [word.box])),
  };
}
