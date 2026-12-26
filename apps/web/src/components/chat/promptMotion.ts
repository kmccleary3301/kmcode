import { useLayoutEffect, type RefObject } from "react";
import {
  ADJUST_MS,
  DISCLOSURE_EASING,
  FEEDBACK_MS,
  GLIDE_EASING,
  GLIDE_MS,
  motionPreference,
} from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import {
  matchWords,
  offsetBox,
  placeWords,
  type Box,
  type PlacedWord,
  type WordRun,
} from "./promptWords";

/** The list scrolls itself, and smoothly, while a run goes on. */
const RUNNING = '[data-streaming], [data-timeline-row-kind="working"]';
const editorSelector = ".composer-tiptap.ProseMirror";
const TEXT = ".user-message-markdown, [data-queued-message-text]";
const FURNITURE =
  'pre, hr, blockquote, table, input, img, video, audio, button, [data-user-message-fade="true"]';

/** The words run a little ahead of their bubble, so they are in place while it still settles. */
const WORDS_MS = GLIDE_MS / 1.8;
const FORM_MS = 110;
const SWAP_MS = 70;
const APPEAR_MS = 120;
const WRAP_PX = 48;
const WRAP_DELAY_MS = 90;
const MOST_RESTYLED = 16;
const HINT_MS = 90;
const LEAVE_MS = 140;
/** How long the words wait for their row, and for the worker to compile its Markdown. */
const WAIT_MS = 600;
const COMPILE_MS = 120;
const JUMP_PX = 24;

/** A copy that shows the same thing but is nothing to the app: no focus, tests, or lookups by ID. */
function bareCopy(source: HTMLElement) {
  const copy = source.cloneNode(true) as HTMLElement;
  const names = [
    "contenteditable",
    "id",
    "data-testid",
    "data-prompt-landing",
    "data-user-message-bubble",
    "data-queued-message-bubble",
  ];
  for (const element of [copy, ...copy.querySelectorAll(names.map((name) => `[${name}]`).join())])
    for (const name of names) element.removeAttribute(name);
  return copy;
}

// ProseMirror owns selection, node views and the next draft. Only a read-only copy travels.
function copyPrompt(editor: HTMLElement) {
  const copy = bareCopy(editor);
  copy.className = "composer-tiptap ProseMirror prompt-flight-text";
  return copy;
}

interface Lift {
  /** The editor's box, clipped like the editor, holding an inert copy of the draft. */
  readonly node: HTMLElement;
  readonly words: readonly PlacedWord[];
  /** What the text covers, relative to the editor. A scrolled draft reaches outside it. */
  readonly text: Box;
  readonly color: string;
}

function liftDraft(editor: HTMLElement, source: DOMRect): Lift {
  const style = getComputedStyle(editor);
  const copy = copyPrompt(editor);
  copy.style.width = `${editor.clientWidth}px`;
  copy.style.padding = style.padding;
  copy.style.marginTop = `${-editor.scrollTop}px`;
  const node = editor.ownerDocument.createElement("div");
  node.className = "prompt-flight-piece";
  node.style.width = `${source.width}px`;
  node.style.height = `${source.height}px`;
  node.append(copy);
  const words = placeWords(editor, source);
  const left = parseFloat(style.paddingLeft);
  const top = parseFloat(style.paddingTop) - editor.scrollTop;
  const bottom = editor.scrollHeight - parseFloat(style.paddingBottom) - editor.scrollTop;
  const right = words.length
    ? Math.max(...words.map((word) => word.box.right))
    : source.width - parseFloat(style.paddingRight);
  return {
    node,
    words,
    text: { left, top, right, bottom },
    color: style.color,
  };
}

/** An empty copy of an element's place in the page, so that the page's CSS dresses what is in it. */
function dressing(target: HTMLElement) {
  const outer = target.ownerDocument.createElement("div");
  let inner = outer;
  const chain: HTMLElement[] = [];
  for (let node = target.parentElement; node; node = node.parentElement) {
    chain.unshift(node);
    if (node.matches(".km-transcript, [data-queued-message-id]")) break;
  }
  for (const node of chain) {
    const step = target.ownerDocument.createElement("div");
    step.className = node.className;
    for (const name of ["data-transcript-style", "data-message-role", "data-queued-message-id"]) {
      const value = node.getAttribute(name);
      if (value !== null) step.setAttribute(name, name === "data-queued-message-id" ? "" : value);
    }
    step.style.display = "contents";
    inner.append(step);
    inner = step;
  }
  outer.style.display = "contents";
  return { outer, inner };
}

const inside = (boxes: readonly Box[]) =>
  boxes
    .map(
      ({ left, top, right, bottom }) =>
        `M${left - 1} ${top - 2}H${right + 1}V${bottom + 2}H${left - 1}Z`,
    )
    .join("");

/**
 * Sends a message off: its bubble forms around the words where they were typed, and grows to its
 * place on a spring while each word goes to where the bubble puts it. The real row is laid out
 * from the first frame and only revealed at the end, so the list and the next draft never wait.
 */
export function startPromptFlight(surface: HTMLElement | null, id: string) {
  const editor = surface?.querySelector<HTMLElement>(editorSelector);
  const canvas = surface?.closest<HTMLElement>('[data-t3-surface="canvas"]');
  if (!surface || !editor || !canvas) return;
  const doc = surface.ownerDocument;
  const view = doc.defaultView;
  const mode = motionPreference(editor);
  if (!view || mode === "off" || doc.documentElement.dataset.mobileComposerRouteTransition) return;
  const source = editor.getBoundingClientRect();
  if (!source.width) return;
  const typed = editor.textContent;
  const plain =
    editor.dataset.composerRichText === "true" &&
    editor.childElementCount === 1 &&
    !editor.querySelector(":not(p, br)");
  const draft = typed?.trim() && mode === "full" ? liftDraft(editor, source) : null;
  const rows = draft ? holdRows(canvas, view) : null;
  const key = CSS.escape(id);
  const selector = `[data-message-id="${key}"] [data-user-message-bubble], [data-queued-message-id="${key}"] [data-queued-message-bubble]`;

  let layer: HTMLElement | undefined;
  let target: HTMLElement | null = null;
  let travel: Animation | undefined;
  let place: DOMRect | undefined;
  let mounted = 0;
  const beside: [Element, Animation][] = [];
  let ended = false;
  const started = view.performance.now();

  /** Lets the list go. What stands beside the bubble, such as its images, rises with it. */
  const letRowsGo = () => {
    const by = rows?.release();
    for (const [node, fade] of beside.splice(0)) {
      fade.play();
      if (by) correct(node, 0, by);
    }
  };
  const release = () => {
    if (surface.dataset.promptLift === id) delete surface.dataset.promptLift;
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    commits.disconnect();
    frames.disconnect();
    moves.disconnect();
    doc.removeEventListener("visibilitychange", finish);
    letRowsGo();
    release();
    layer?.remove();
    if (target) delete target.dataset.promptLanding;
  };
  /** The words rest where they were typed until their bubble is laid out. */
  const lift = () => {
    if (!draft || layer) return;
    layer = doc.createElement("div");
    layer.className = "prompt-flight";
    layer.ariaHidden = "true";
    layer.inert = true;
    layer.style.translate = `${source.left}px ${source.top}px`;
    layer.append(draft.node);
    surface.dataset.promptLift = id;
    doc.body.append(layer);
    frames.observe(layer);
    const list = canvas.querySelector(".messages-timeline-scroll");
    if (list)
      moves.observe(list, {
        attributes: true,
        attributeFilter: ["style"],
        childList: true,
        subtree: true,
      });
    view.requestAnimationFrame(nextFrame);
  };
  const land = (bubble: HTMLElement) => {
    target = bubble;
    mounted = view.performance.now();
    if (
      draft &&
      bubble.querySelector(TEXT) &&
      !bubble.closest('[data-transcript-style="terminal"]')
    ) {
      bubble.dataset.promptLanding = "";
      for (const sibling of bubble.parentElement?.children ?? []) {
        if (sibling === bubble) continue;
        // The words come up through what stands under their bubble.
        const under = bubble.compareDocumentPosition(sibling) & bubble.DOCUMENT_POSITION_FOLLOWING;
        const fade = sibling.animate([{ opacity: 0 }, {}], {
          duration: ADJUST_MS,
          delay: under ? GLIDE_MS / 2 : 0,
          fill: "backwards",
        });
        fade.pause();
        beside.push([sibling, fade]);
      }
      lift();
      return;
    }
    if (bubble.getAnimations().length === 0) {
      bubble.animate(
        mode === "full" ? [{ opacity: 0, transform: "translateY(4px)" }, {}] : [{ opacity: 0 }, {}],
        { duration: mode === "full" ? ADJUST_MS : FEEDBACK_MS, easing: DISCLOSURE_EASING },
      );
    }
    finish();
  };
  const takeOff = (layer: HTMLElement, draft: Lift, bubble: HTMLElement) => {
    const text = bubble.querySelector<HTMLElement>(TEXT);
    const box = bubble.getBoundingClientRect();
    const scroller = canvas.querySelector(".messages-timeline-scroll")?.getBoundingClientRect();
    if (
      !text ||
      !box.width ||
      box.bottom <= Math.max(0, scroller?.top ?? 0) ||
      box.top >= view.innerHeight
    )
      return dissolve(layer);
    commits.disconnect();
    const flight = formBubble(draft, source, bubble, text, box);
    travel = flight.travel;
    place = box;
    layer.style.translate = `${box.left}px ${box.top}px`;
    layer.replaceChildren(flight.shell);
    letRowsGo();
    view.setTimeout(release, HINT_MS);
  };
  /** Nothing in view to land on, so the words leave from where they are. */
  const dissolve = (layer: HTMLElement) => {
    commits.disconnect();
    letRowsGo();
    release();
    if (target) delete target.dataset.promptLanding;
    target = null;
    travel = layer.animate([{}, { opacity: 0, transform: "translateY(-6px)" }], {
      duration: LEAVE_MS,
      easing: DISCLOSURE_EASING,
      fill: "forwards",
    });
  };
  const step = () => {
    if (ended || !layer) return;
    if (!layer.isConnected || (travel && travel.playState !== "running")) return finish();
    follow();
    // The server's copy of a message can replace the optimistic row on the way.
    if (target && !target.isConnected) {
      target = doc.querySelector<HTMLElement>(selector);
      if (!target) return finish();
      target.dataset.promptLanding = "";
    }
    const now = view.performance.now();
    if (!target) {
      if (!travel && now - started > WAIT_MS) dissolve(layer);
      return;
    }
    if (travel || !draft) return;
    // Until its Markdown is compiled the bubble shows the source, which is all there is to
    // plain text.
    const pending = target.querySelector("[data-markdown-pending]");
    const waits = pending && !(plain && pending.textContent?.trim() === typed?.trim());
    if (!waits || now - mounted > COMPILE_MS) takeOff(layer, draft, target);
  };
  /** Follows a moving row exactly, but glides over a correction of the list's layout. */
  const follow = () => {
    if (ended || !layer) return;
    rows?.track();
    if (!place || !target?.isConnected) return;
    const next = target.getBoundingClientRect();
    const x = place.x - next.x;
    const y = place.y - next.y;
    if (!x && !y) return;
    place = next;
    layer.style.translate = `${next.x}px ${next.y}px`;
    if (Math.abs(x) > JUMP_PX || Math.abs(y) > JUMP_PX) correct(layer, x, y);
  };
  // The list corrects its layout in resize observers, after animation frames ran. Resizing the
  // layer on each frame reports back among those, and the list's own writes report the rest, so
  // what is about to be painted is always accounted for.
  const moves = new MutationObserver(() => follow());
  // oxlint-disable-next-line t3code/no-raw-resize-observer -- Native per-frame delivery drives the hand-timed send flight before paint.
  const frames = new ResizeObserver(step);
  const nextFrame = () => {
    if (ended || !layer) return;
    if (doc.hidden) return finish();
    layer.style.width = layer.style.width === "1px" ? "2px" : "1px";
    view.requestAnimationFrame(nextFrame);
  };
  // Runs before the commit it reports is painted, so the words never blink out in between.
  const commits = new MutationObserver(() => {
    if (target) return;
    const bubble = doc.querySelector<HTMLElement>(selector);
    if (bubble) land(bubble);
    else if (editor.textContent !== typed || !editor.isConnected) lift();
  });
  commits.observe(doc.body, { childList: true, characterData: true, subtree: true });
  doc.addEventListener("visibilitychange", finish);
  // A send that is never shown, such as one that opens another thread, leaves nothing behind.
  view.setTimeout(() => {
    if (!layer) finish();
  }, WAIT_MS);
}

/** Moves what is already in motion over a jump of (-x, -y), without a jump of its own. */
function correct(node: Element, x: number, y: number) {
  node.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], {
    duration: GLIDE_MS,
    easing: GLIDE_EASING,
    composite: "add",
  });
}

/** Lays the words over the bubble's box as they stood in the draft, and starts both moving. */
function formBubble(
  draft: Lift,
  source: DOMRect,
  bubble: HTMLElement,
  text: HTMLElement,
  box: DOMRect,
) {
  const doc = bubble.ownerDocument;
  const skin = getComputedStyle(bubble);
  const to = text.getBoundingClientRect();
  const body = text.closest<HTMLElement>("[data-user-message-body]")?.getBoundingClientRect();
  // A folded message shows its first lines and a long draft its last, so those only change over.
  const folded = body !== undefined && body.height < to.height - 1;
  const typedTop = folded ? Math.max(0, draft.text.top) : draft.text.top;
  const typedBottom = folded ? Math.min(source.height, draft.text.bottom) : draft.text.bottom;
  const match = matchWords(draft.words, placeWords(text, body ?? to, box));
  // The bubble starts as the box its padding makes around the draft.
  const start = {
    left: source.left + draft.text.left - (to.left - box.left),
    top: source.top + typedTop - (to.top - box.top),
  };
  const kept =
    match.runs.length > 0 &&
    match.arriving.length + match.leaving.length === 0 &&
    match.runs.every(
      (run) =>
        run.alike &&
        Math.abs(run.from.left + source.left - start.left - run.to.left) < 1 &&
        Math.abs(run.from.top + source.top - start.top - run.to.top) < 1,
    );
  const width = kept
    ? box.width
    : draft.text.right - draft.text.left + (to.left - box.left) + (box.right - to.right);
  const height = kept
    ? box.height
    : typedBottom - typedTop + (to.top - box.top) + (box.bottom - (body ?? to).bottom);

  const shell = doc.createElement("div");
  shell.className = "prompt-flight-shell";
  Object.assign(shell.style, {
    width: `${box.width}px`,
    height: `${box.height}px`,
    border: skin.border,
    borderRadius: skin.borderRadius,
    backgroundColor: skin.backgroundColor,
  });
  const { outer, inner } = dressing(bubble);
  shell.append(outer);
  const glide = { duration: GLIDE_MS, easing: GLIDE_EASING };
  const travel = shell.animate(
    [
      { transform: `translate(${start.left - box.left}px, ${start.top - box.top}px)` },
      { transform: "none" },
    ],
    glide,
  );
  if (Math.abs(width - box.width) > 0.5 || Math.abs(height - box.height) > 0.5)
    shell.animate([{ width: `${width}px`, height: `${height}px` }, {}], glide);
  shell.animate([{ backgroundColor: "transparent", borderColor: "transparent" }, {}], {
    duration: FORM_MS,
  });

  const edge = { x: parseFloat(skin.borderLeftWidth), y: parseFloat(skin.borderTopWidth) };
  const ink = getComputedStyle(text).color;
  const landed = (clip?: string) => {
    const copy = bareCopy(bubble);
    copy.classList.add("prompt-flight-bubble");
    copy.style.width = `${box.width}px`;
    copy.style.height = `${box.height}px`;
    copy.style.left = `${-edge.x}px`;
    copy.style.top = `${-edge.y}px`;
    if (clip !== undefined) copy.style.clipPath = `path("${clip}")`;
    inner.append(copy);
    if (ink !== draft.color) {
      copy
        .querySelector(TEXT)
        ?.animate([{ color: draft.color }, {}], { duration: FORM_MS, easing: "linear" });
    }
    return copy;
  };
  if (kept) {
    landed();
    return { shell, travel };
  }

  // From here on, draft boxes are relative to where the bubble starts.
  const shift = { x: source.left - start.left, y: source.top - start.top };
  const typed = (boxes?: readonly Box[]) => {
    const copy = draft.node.cloneNode(true) as HTMLElement;
    copy.style.left = `${shift.x - edge.x}px`;
    copy.style.top = `${shift.y - edge.y}px`;
    if (boxes) copy.style.clipPath = `path("${inside(boxes)}")`;
    outer.append(copy);
    return copy;
  };
  const words = { duration: WORDS_MS, easing: GLIDE_EASING };
  const appear = (node: HTMLElement, delay = 0) =>
    node.animate([{ opacity: 0 }, {}], { duration: APPEAR_MS, delay, fill: "backwards" });
  const vanish = (node: HTMLElement) =>
    node.animate([{}, { opacity: 0 }], { duration: SWAP_MS, fill: "forwards" });

  if (!match.runs.length) {
    vanish(typed());
    appear(landed(), SWAP_MS / 2);
    return { shell, travel };
  }
  const arriving = [...match.arriving];
  const leaving = [...match.leaving];
  const wrapped: Box[] = [];
  const moved = new Map<string, { x: number; y: number; boxes: Box[] }>();
  const restyled: { from: Box; to: Box; run: WordRun }[] = [];
  for (const run of match.runs) {
    const from = offsetBox(run.from, shift.x, shift.y);
    const x = from.left - run.to.left;
    const y = from.top - run.to.top;
    // A word that wraps to another line would cross the others on its way.
    if (Math.abs(x) > WRAP_PX) {
      leaving.push(run.from);
      wrapped.push(run.to);
    } else if (run.alike) {
      const together = `${Math.round(x)} ${Math.round(y)}`;
      const group = moved.get(together);
      if (group) group.boxes.push(run.to);
      else moved.set(together, { x, y, boxes: [run.to] });
    } else if (restyled.length < MOST_RESTYLED) {
      restyled.push({ from, to: run.to, run });
    } else {
      leaving.push(run.from);
      arriving.push(run.to);
    }
  }
  if (leaving.length) vanish(typed(leaving));
  for (const { x, y, boxes } of moved.values()) {
    const node = landed(inside(boxes));
    if (Math.abs(x) + Math.abs(y) > 0.5)
      node.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], words);
  }
  for (const { from, to: end, run } of restyled) {
    // Both forms keep one shared width while they change over, so that the text is never double.
    const sx = (from.right - from.left) / (end.right - end.left);
    const sy = (from.bottom - from.top) / (end.bottom - end.top);
    const x = from.left - end.left;
    const y = from.top - end.top;
    const after = landed(inside([end]));
    after.style.transformOrigin = `${end.left}px ${end.top}px`;
    after.animate(
      [{ transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})` }, { transform: "none" }],
      words,
    );
    after.animate([{ opacity: 0 }, {}], { duration: SWAP_MS });
    const before = typed([run.from]);
    before.style.transformOrigin = `${run.from.left}px ${run.from.top}px`;
    before.animate(
      [
        { transform: "none" },
        { transform: `translate(${-x}px, ${-y}px) scale(${1 / sx}, ${1 / sy})` },
      ],
      words,
    );
    vanish(before);
  }
  if (wrapped.length) appear(landed(inside(wrapped)), WRAP_DELAY_MS);
  // Bullets, code frames, the fold and anything else that no word stands for.
  if (arriving.length || bubble.querySelector(FURNITURE)) {
    const rest = landed();
    const hole = inside(match.runs.map((run) => run.to));
    rest.style.clipPath = `path(evenodd, "M0 0H${box.width}V${box.height}H0Z${hole}")`;
    appear(rest);
  }
  return { shell, travel };
}

let letGo: (() => void) | undefined;

/**
 * Holds the rows on screen where they were when the list makes room, then lets them go on the
 * message's spring. Only a pinned, settled list moves, never a live reply or a reading position.
 */
function holdRows(canvas: HTMLElement, view: Window) {
  letGo?.();
  letGo = undefined;
  const viewport = canvas.querySelector<HTMLElement>(".messages-timeline-scroll");
  if (
    !viewport ||
    viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight >= 2 ||
    viewport.querySelector(RUNNING)
  )
    return null;
  // Where the layout has a row, without what this has moved it by.
  const topOf = (node: HTMLElement) =>
    node.getBoundingClientRect().top -
    (parseFloat(view.getComputedStyle(node).translate.split(" ")[1] ?? "0") || 0);
  let rows = Array.from(
    viewport.querySelectorAll<HTMLElement>(".messages-timeline-row-frame"),
    (frame) => {
      // Legend applies paint containment one level above the frame. Moving the frame alone
      // would clip the last lines of each reply against its cell while the list makes room.
      const cell = frame.parentElement;
      const node =
        cell && /paint|content|strict/.test(view.getComputedStyle(cell).contain) ? cell : frame;
      return { node, frame, top: topOf(node), held: 0 };
    },
  );
  let holding = true;
  /** Returns how far the last row has to go. */
  const release = () => {
    if (!holding) return 0;
    holding = false;
    for (const { node, held } of rows) {
      node.style.translate = "";
      if (held) correct(node, 0, held);
    }
    return rows.at(-1)?.held ?? 0;
  };
  // From here on, what moves the rows is the reader or the next message.
  const leave = () => {
    release();
    rows = [];
  };
  for (const type of ["wheel", "touchmove", "pointerdown"] as const)
    viewport.addEventListener(type, leave, { once: true, passive: true });
  letGo = leave;
  return {
    release,
    track: () => {
      if (viewport.querySelector(RUNNING)) leave();
      rows = rows.filter(({ node, frame }) => frame.isConnected && node.contains(frame));
      const tops = rows.map(({ node }) => topOf(node));
      rows.forEach((row, index) => {
        const by = row.top - tops[index]!;
        if (Math.abs(by) < 0.5 || Math.abs(by) > view.innerHeight) return;
        row.top = tops[index]!;
        if (holding) {
          row.held += by;
          row.node.style.translate = `0px ${row.held}px`;
        } else correct(row.node, 0, by);
      });
    },
  };
}

/** Resize only the glass and outline. The layout, caret and footer reach their destination immediately. */
export function useComposerMotion(ref: RefObject<HTMLElement | null>, draftKey: string) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observes the editor surface for line wraps and attachments between commits.
  useLayoutEffect(() => {
    const surface = ref.current;
    const host = surface?.closest<HTMLElement>('[data-slot="composer-host"]');
    const shell = surface?.closest<HTMLElement>('[data-slot="composer-shell"]');
    if (!surface || !host || !shell || typeof ResizeObserver === "undefined") return;
    const arm = requestAnimationFrame(() => {
      surface.dataset.composerReady = "";
    });
    let previous: ResizeObserverSize | undefined;
    let running: Animation[] = [];
    const detach = observeResize(host, (entries) => {
      const next = entries.at(-1)?.borderBoxSize[0];
      const last = previous;
      previous = next;
      if (
        typeof KeyframeEffect === "undefined" ||
        !("pseudoElement" in KeyframeEffect.prototype) ||
        !last ||
        !next ||
        !last.blockSize ||
        !next.blockSize ||
        last.inlineSize !== next.inlineSize ||
        Math.abs(last.blockSize - next.blockSize) < 1 ||
        motionPreference(host) !== "full" ||
        surface.dataset.chatComposerMobileCollapsed === "true" ||
        shell.querySelector("[data-composer-banner-surface]")
      )
        return;
      const current = getComputedStyle(host, "::after").transform;
      // Keep the growing outline outside the new first line, even after pasting a whole file.
      const previousSize = last.blockSize * (current === "none" ? 1 : new DOMMatrix(current).m22);
      const from = Math.max(previousSize, next.blockSize - 8);
      // The field closes behind a sent message, on the same spring.
      const sent = surface.dataset.promptLift !== undefined && from > next.blockSize;
      for (const animation of running) animation.cancel();
      running = [host, shell.hasAttribute("data-context-row") ? host : shell].map(
        (element, index) =>
          element.animate(
            [{ transform: `scaleY(${from / next.blockSize})` }, { transform: "none" }],
            {
              pseudoElement: index === 0 ? "::after" : "::before",
              duration: sent ? GLIDE_MS : from > next.blockSize ? FEEDBACK_MS : ADJUST_MS,
              easing: sent ? GLIDE_EASING : DISCLOSURE_EASING,
            },
          ),
      );
    });
    return () => {
      cancelAnimationFrame(arm);
      delete surface.dataset.composerReady;
      detach();
      for (const animation of running) animation.cancel();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new draft key resets the observer baseline for the next send animation.
  }, [ref, draftKey]);
}
