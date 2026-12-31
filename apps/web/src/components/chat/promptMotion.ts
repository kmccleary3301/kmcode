import { useLayoutEffect, type RefObject } from "react";
import {
  ADJUST_MS,
  DISCLOSURE_EASING,
  FEEDBACK_MS,
  MOVE_EASING,
  MOVE_MS,
  carryFrom,
  motionPreference,
} from "~/lib/motion";
import {
  carryTranscript,
  FOLLOW_PROMPT,
  holdPromptRows,
  scrollEnd,
  seePlaces,
  SEND_ADJUST_MS,
  SEND_SWAP_EASING,
  SEND_TIMING,
  shareClock,
  unfinished,
} from "./rowGlide";
import {
  capturePromptImages,
  handOffImages,
  movedPromptImages,
  movePromptImages,
  releasePromptImages,
} from "./attachmentMotion";
import { beginDelivery, endDelivery, holdPromptResponse, joinDrift } from "./timelineArrival";
import { LIVE_ACTIVITY_ROW_ID } from "./MessagesTimeline.logic";
import { observeResize } from "~/lib/observeResize";
import { FOLDED_HEIGHT_REM } from "./useTallEnoughToFold";
import { matchWords, offsetBox, placeWords, type Box, type PlacedWord } from "./promptWords";

const editorSelector = ".composer-tiptap.ProseMirror";
const BUBBLE = "[data-user-message-bubble], [data-queued-message-bubble]";
const TEXT = ".user-message-markdown, [data-queued-message-text]";
const FURNITURE =
  'pre, hr, blockquote, table, input, img, video, audio, button, [data-user-message-fade="true"]';

const SWAP_MS = 90;
const WRAP_PX = 48;
const HINT_MS = 90;
const WAIT_MS = 600;
/** A queued card waits in its place, so a slow server costs nothing. */
const PROMOTE_WAIT_MS = 15_000;
const COMPILE_MS = 120;
const ONE_LINE_PX = 32;
/** Leave the last tenth of the eased path for landing instead of accelerating a late correction. */
const LANDING_FRACTION = 0.1;

/** A copy that shows the same thing but is nothing to the app: no focus, tests, or lookups by ID. */
function bareCopy(source: HTMLElement) {
  const copy = source.cloneNode(true) as HTMLElement;
  const names = [
    "contenteditable",
    "id",
    "data-testid",
    "data-prompt-image",
    "data-message-id",
    "data-queued-message-id",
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

/** What a card shows only under the pointer. Its copy has none, and keeps what was seen. */
const ON_HOVER = "span.opacity-0";

interface Lift {
  /** The editor's box, clipped like the editor, holding an inert copy of the draft. */
  readonly node: HTMLElement;
  readonly words: readonly PlacedWord[];
  /** What the text covers, relative to the editor. A scrolled draft reaches outside it. */
  readonly text: Box;
  color: string;
  card?: { border: string; radius: string; fill: string };
}

/** A pop-out makes its nodes with the opener's document. An animation runs on the clock of the
 * document its node is in, so a node joins the one it is drawn in before it moves. */
const makeBox = (doc: Document) => doc.adoptNode(doc.createElement("div"));

function liftDraft(editor: HTMLElement, source: DOMRect): Lift {
  const style = getComputedStyle(editor);
  const copy = copyPrompt(editor);
  copy.style.width = `${editor.clientWidth}px`;
  copy.style.padding = style.padding;
  copy.style.marginTop = `${-editor.scrollTop}px`;
  const node = makeBox(editor.ownerDocument);
  node.className = "prompt-flight-piece";
  node.style.width = `${source.width}px`;
  node.style.height = `${source.height}px`;
  node.append(copy);
  const words = placeWords(editor, source);
  const visible = words.filter((word) => !word.unseen);
  const left = visible.length
    ? Math.min(...visible.map((word) => word.box.left))
    : parseFloat(style.paddingLeft);
  const top = visible.length
    ? Math.min(...visible.map((word) => word.box.top))
    : parseFloat(style.paddingTop) - editor.scrollTop;
  const bottom = visible.length
    ? Math.max(...visible.map((word) => word.box.bottom))
    : editor.scrollHeight - parseFloat(style.paddingBottom) - editor.scrollTop;
  const right = visible.length
    ? Math.max(...visible.map((word) => word.box.right))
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
  const outer = makeBox(target.ownerDocument);
  let inner = outer;
  const chain: HTMLElement[] = [];
  for (let node = target.parentElement; node; node = node.parentElement) {
    chain.unshift(node);
    if (node.matches(".km-transcript, [data-queued-message-id]")) break;
  }
  for (const node of chain) {
    const step = makeBox(target.ownerDocument);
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

const active = new Map<
  string,
  { surface: HTMLElement; cancel: () => void; sync: () => void; clip: () => void }
>();
/** The composer's drawn edge on its way: how far above its place it set out, and on what clock. */
const edges = new WeakMap<HTMLElement, { readonly clock: Animation; readonly by: number }>();
const queuing = new Set<string>();
const AT_END_PX = 2;

/** The composer ref supplies the live editor. Its caller knows which destination owns the draft. */
export function animateSubmission(id: string, queued: boolean, animate: () => void) {
  if (queued) queuing.add(id);
  try {
    animate();
  } finally {
    queuing.delete(id);
  }
}

export function startPromptFlight(surface: HTMLElement | null, id: string) {
  if (surface) fly(surface, id, queuing.has(id) ? "queue" : "send");
}

/** Names the message a press sent, and with `now` takes the reader to the end. */
const followPrompt = (viewport: HTMLElement, id: string, now: boolean, instant = false) =>
  viewport.dispatchEvent(new CustomEvent(FOLLOW_PROMPT, { detail: { id, now, instant } }));

/** Queue cards leave with the commit that brings the message. This holds the rows before any
 * other observer of that commit can move them. */
export const settlePrompt = (id: string) => active.get(id)?.sync();

/** The message has no place to land in, such as a card behind "Show all". */
export const dropPrompt = (id: string) => active.get(id)?.cancel();

export function promotePrompt(item: HTMLElement, id: string) {
  const canvas = item.closest<HTMLElement>('[data-t3-surface="canvas"]');
  const surface = canvas?.querySelector<HTMLElement>("[data-chat-composer-surface]");
  if (surface) return fly(surface, id, "promote", item);
}

function fly(
  surface: HTMLElement,
  id: string,
  path: "queue" | "send" | "promote",
  item?: HTMLElement,
) {
  active.get(id)?.cancel();
  const canvas = surface.closest<HTMLElement>('[data-t3-surface="canvas"]');
  const editor = surface.querySelector<HTMLElement>(editorSelector);
  const origin = item?.querySelector<HTMLElement>("[data-queued-message-bubble]") ?? editor;
  const doc = surface.ownerDocument;
  const view = doc.defaultView;
  if (!canvas || !view || !origin) return;
  const viewport = canvas.querySelector<HTMLElement>(".messages-timeline-scroll");
  const host = surface.closest<HTMLElement>('[data-slot="composer-host"]') ?? surface;
  // Enter sends like a click does, so the message travels either way.
  const instant =
    motionPreference(surface) !== "full" ||
    !!doc.documentElement.dataset.mobileComposerRouteTransition;
  let source = origin.getBoundingClientRect();
  let edge = host.getBoundingClientRect().top;
  const pressed = source;
  const promote = path === "promote";
  const queued = path === "queue";
  const textSource = promote ? origin.querySelector<HTMLElement>(TEXT) : origin;
  const typed = textSource?.textContent ?? "";
  const photos = capturePromptImages(item ?? surface, id);
  const draft =
    !instant && source.width && textSource && typed.trim()
      ? promote
        ? liftCard(origin, textSource, source)
        : liftDraft(textSource, source)
      : null;
  const moving = !instant && (!!draft || photos.length > 0);
  if (!queued) beginDelivery(id, instant);
  // The work under way moves below the message once it lands, and takes the room kept for it.
  const working = viewport?.querySelector<HTMLElement>(
    `[data-timeline-row-id="${LIVE_ACTIVITY_ROW_ID}"]`,
  );
  const landed =
    !queued && moving ? holdPromptResponse(id, working?.offsetHeight || undefined) : undefined;
  // A queued card makes room under the last row, and who reads there stays at the end.
  const follows =
    !queued || (viewport !== null && scrollEnd(viewport) - viewport.scrollTop <= AT_END_PX);
  let rows =
    moving && viewport && !promote
      ? holdPromptRows(viewport, edge, id, follows, path === "send")
      : null;
  // Nothing is held while a queued card waits for the server: the reader can scroll, and a
  // refusal has nothing to put back. Its last frame says where everything was seen.
  let places: ReturnType<typeof seePlaces> | undefined;
  const actions = item?.querySelector<HTMLElement>("[data-queue-actions]");
  let actionsAt:
    | { readonly box: DOMRect; readonly opacity: string; readonly hovered: readonly string[] }
    | undefined;
  let workingAt = working?.getBoundingClientRect();
  const look = () => {
    if (!viewport || !origin.isConnected) return;
    source = origin.getBoundingClientRect();
    edge = host.getBoundingClientRect().top;
    // The card brightens as it is pressed, and leaves the way it looks by then.
    if (draft?.card && textSource) {
      const { border, borderRadius, backgroundColor } = getComputedStyle(origin);
      draft.color = getComputedStyle(textSource).color;
      draft.card = { border, radius: borderRadius, fill: backgroundColor };
    }
    if (actions)
      actionsAt = {
        box: actions.getBoundingClientRect(),
        opacity: getComputedStyle(actions).opacity,
        hovered: [...actions.querySelectorAll(ON_HOVER)].map(
          (part) => getComputedStyle(part).opacity,
        ),
      };
    if (working?.isConnected) workingAt = working.getBoundingClientRect();
    places = seePlaces(viewport);
  };
  const key = CSS.escape(id);
  const selector = queued ? `[data-queued-message-id="${key}"]` : `[data-message-id="${key}"]`;
  const abort = new AbortController();
  const options = { signal: abort.signal, passive: true, capture: true };
  let destination: HTMLElement | null = null;
  let layer: HTMLElement | undefined;
  let well: HTMLElement | undefined;
  // The way out keeps its shape and goes where the edge of the glass goes. What it holds stays.
  let panes: HTMLElement[] = [];
  // What the layer and the well hold travels in these, so one correction moves all of it.
  let drift: HTMLElement[] = [];
  let carriers: HTMLElement[] = [];
  let bend = { from: { x: 0, y: 0 }, to: { x: 0, y: 0 } };
  let travel: Animation | undefined;
  let frame = 0;
  let expiry = 0;
  let readyAt = 0;
  const rem = parseFloat(getComputedStyle(doc.documentElement).fontSize) || 16;
  let place: DOMRect | undefined;
  let typing = false;
  const clearHint = () => {
    if (surface.dataset.promptLift === id) delete surface.dataset.promptLift;
  };
  const finish = (interrupt = false) => {
    if (abort.signal.aborted) return;
    abort.abort();
    active.delete(id);
    observer.disconnect();
    layout.disconnect();
    view.cancelAnimationFrame(frame);
    view.clearTimeout(expiry);
    rows?.finish(interrupt);
    clearHint();
    layer?.remove();
    well?.remove();
    if (destination) {
      handOffImages(photos, destination);
      delete destination.dataset.promptLanding;
    }
    releasePromptImages(id, photos);
    landed?.();
  };
  const cancel = () => finish();
  const interrupt = () => finish(true);
  const lift = () => {
    if (well || !moving) return;
    view.cancelAnimationFrame(frame);
    if (promote && viewport) {
      followPrompt(viewport, id, true);
      rows = holdPromptRows(viewport, edge, id, true, false, places?.());
      movedPromptImages(photos, source.left - pressed.left, source.top - pressed.top);
      view.clearTimeout(expiry);
      expiry = view.setTimeout(cancel, WAIT_MS);
    }
    layer = makeBox(doc);
    layer.className = "prompt-flight";
    layer.ariaHidden = "true";
    layer.inert = true;
    well = layer.cloneNode(false) as HTMLElement;
    well.className = "prompt-flight-well";
    const hold = (parent: HTMLElement) => {
      const box = makeBox(doc);
      box.className = "prompt-flight-box";
      parent.append(box);
      return box;
    };
    panes = [layer, well].map(hold);
    const held = panes.map(hold);
    drift = held.map(hold);
    carriers = drift.map(hold);
    if (draft) {
      Object.assign(draft.node.style, { left: `${source.left}px`, top: `${source.top}px` });
      carriers[1]!.append(draft.node);
    }
    if (!promote) surface.dataset.promptLift = id;
    canvas.append(layer, well);
    const offset = layer.getBoundingClientRect();
    for (const node of [layer, well]) {
      node.style.left = `${-offset.left}px`;
      node.style.top = `${-offset.top}px`;
    }
    for (const photo of photos) carriers[1]!.append(photo.node);
    /** What the message leaves behind goes from where it was last seen. */
    const letGo = (copy: HTMLElement, { top, left, width }: DOMRect, opacity: string) => {
      Object.assign(copy.style, {
        position: "absolute",
        top: `${top}px`,
        left: `${left}px`,
        width: `${width}px`,
      });
      copy.animate([{ opacity }, { opacity: 0 }], {
        duration: SWAP_MS,
        easing: SEND_SWAP_EASING,
        fill: "forwards",
      });
    };
    if (actions && actionsAt) {
      const controls = bareCopy(actions);
      for (const [index, part] of controls.querySelectorAll<HTMLElement>(ON_HOVER).entries())
        part.style.opacity = actionsAt.hovered[index] ?? "0";
      held[0]!.append(controls);
      letGo(controls, actionsAt.box, actionsAt.opacity);
    }
    // The work under way comes back below the message.
    if (working && workingAt) {
      const { outer, inner } = dressing(working);
      const copy = bareCopy(working);
      delete copy.dataset.timelineRowId;
      inner.append(copy);
      held[0]!.append(outer);
      letGo(copy, workingAt, "1");
    }
    frame = view.requestAnimationFrame(step);
  };
  // Only ink and the selected photos can leave through the draft well. The shell and
  // the queue controls are always cut at the upper edge of the glass.
  // What stands on the glass covers what passes behind it as well. The task tabs only do as far
  // as they reach: a message goes up beside them in full view.
  const dockOf = (top: number) => {
    const shell = host.closest<HTMLElement>('[data-slot="composer-shell"]') ?? host;
    const banner = top - shell.getBoundingClientRect().top;
    const strip = shell.querySelector<HTMLElement>("[data-composer-status-bumps]");
    if (!strip || getComputedStyle(strip).position !== "absolute")
      return { banner, tabs: 0, reach: 0 };
    const last = [...strip.querySelectorAll("[data-composer-status-bump]")].at(-1);
    return {
      banner,
      tabs: strip.offsetHeight,
      reach: Math.min(
        strip.getBoundingClientRect().right,
        last?.getBoundingClientRect().right ?? 0,
      ),
    };
  };
  const clip = () => {
    if (!layer || !well) return;
    const r = host.getBoundingClientRect();
    const dock = dockOf(r.top);
    const base = viewport?.getBoundingClientRect();
    const top = Math.max(0, base?.top ?? 0);
    const left = base?.left ?? r.left;
    const right = base?.right ?? r.right;
    const glass = edges.get(host);
    const moves = glass?.clock.playState === "running" ? glass : undefined;
    // The compositor moves the tabs, and a cut drawn by the page could trail them by a frame. So
    // the cut keeps its shape and is moved the same way, with room for the way it has to go.
    const by = moves?.by ?? 0;
    const room = Math.abs(by);
    const y = r.top;
    const edge = y - dock.banner;
    const over = edge - dock.tabs;
    const beside = Math.min(right, Math.max(left, dock.reach));
    const bottom = room + Math.max(y, source.bottom, ...photos.map((photo) => photo.source.bottom));
    const above = `${left}px ${-room}px,${right}px ${-room}px,${right}px ${edge}px`;
    const tabs = `${beside}px ${edge}px,${beside}px ${over}px,${left}px ${over}px`;
    const mask = `polygon(${above},${tabs})`;
    // The field and what is above its dock, joined by a line with no width.
    const opening = `polygon(${above},${r.right}px ${edge}px,${r.right}px ${bottom}px,${r.left}px ${bottom}px,${r.left}px ${y}px,${r.right}px ${y}px,${r.right}px ${edge}px,${tabs})`;
    for (const node of [layer, well])
      node.style.clipPath = `inset(${top}px ${view.innerWidth - right}px 0 ${left}px)`;
    // The field is only open while nothing new stands in it.
    const shapes = [mask, promote || typing || editor?.textContent ? mask : opening];
    for (const [index, pane] of panes.entries()) {
      pane.style.clipPath = shapes[index]!;
      for (const [node, from] of [
        [pane, -by],
        [pane.firstElementChild!, by],
      ] as const) {
        for (const previous of node.getAnimations()) previous.cancel();
        if (!moves) continue;
        const { duration, easing } = moves.clock.effect!.getTiming();
        shareClock(
          node.animate([{ translate: `0 ${from}px` }, { translate: "0 0" }], {
            duration: duration!,
            easing: easing!,
          }),
          moves.clock,
        );
      }
    }
  };
  const step = () => {
    if (abort.signal.aborted) return;
    if (!canvas.isConnected || !surface.isConnected || layer?.isConnected === false)
      return finish();
    if (!destination) {
      if (promote && !well) look();
      else rows?.track();
      frame = view.requestAnimationFrame(step);
      return;
    }
    if (!layer || !well) return;
    const bubble = destination.querySelector<HTMLElement>(BUBBLE);
    const text = bubble?.querySelector<HTMLElement>(TEXT);
    if (!bubble || bubble.closest('[data-transcript-style="terminal"]')) return finish();
    const pending = bubble.querySelector<HTMLElement>("[data-markdown-pending]");
    const body = bubble.querySelector<HTMLElement>("[data-user-message-body]");
    // Compiling can turn a tall draft into a short message, and a tall message folds a frame
    // after it is there. The bubble that travels is the one that stays.
    const content = body?.firstElementChild;
    const unsettled = pending
      ? pending.offsetHeight > FOLDED_HEIGHT_REM * rem ||
        pending.textContent?.trim() !== typed.trim()
      : content instanceof HTMLElement &&
        content.offsetHeight >= FOLDED_HEIGHT_REM * 2 * rem !==
          (body?.dataset.userMessageCollapsible === "true");
    if (draft && (!text || unsettled) && view.performance.now() - readyAt < COMPILE_MS) {
      frame = view.requestAnimationFrame(step);
      return;
    }
    rows?.track();
    const box = bubble.getBoundingClientRect();
    if (!box.width || box.top >= view.innerHeight) return finish();
    place = box;
    const [cut, open] = carriers;
    if (!cut || !open) return finish();
    open.replaceChildren();
    clip();
    if (draft && text) {
      const flight = formBubble(draft, source, bubble, text, box);
      cut.append(flight.shell, flight.arriving);
      joinDrift(flight.shell);
      open.append(flight.ink);
      travel = flight.travel;
    }
    const imageTravel = movePromptImages(photos, destination, open, promote);
    travel ??= imageTravel;
    if (!travel) return finish();
    rows?.play();
    // The list can move its end by scrolling alone, which no mutation tells.
    const follow = () => {
      frame = view.requestAnimationFrame(follow);
      sync();
    };
    follow();
    view.clearTimeout(expiry);
    // Several lines cross the whole field on their way out.
    if (!draft || draft.text.bottom - draft.text.top <= ONE_LINE_PX)
      view.setTimeout(clearHint, HINT_MS);
    travel.finished.then(() => {
      if (abort.signal.aborted) return;
      // A last measurement can arrive too late to bend the flight. Let the real row
      // carry the remaining distance from the exact point the copy reached.
      const target = destination?.querySelector(BUBBLE);
      if (target?.isConnected && destination?.matches(selector)) {
        const next = target.getBoundingClientRect();
        const offset = cut.getBoundingClientRect();
        const x = box.left + offset.left - next.left;
        const y = box.top + offset.top - next.top;
        if (Math.abs(x) + Math.abs(y) >= 0.5 && motionPreference(destination) === "full")
          carryFrom(
            destination,
            { translate: `${x}px ${y}px` },
            { translate: "0px 0px" },
            { duration: MOVE_MS, easing: MOVE_EASING },
          );
      }
      finish();
    }, cancel);
  };
  // Without a flight the list still goes to a sent card only once the server took it.
  const land = () => {
    if (promote && viewport) {
      carryTranscript(viewport, view.performance.now() + SEND_TIMING.duration);
      followPrompt(viewport, id, true, true);
    }
    finish();
  };
  const sync = () => {
    if (abort.signal.aborted) return;
    if (!surface.isConnected || !canvas.isConnected) return finish();
    if (!destination?.isConnected || !destination.matches(selector)) {
      if (destination) delete destination.dataset.promptLanding;
      const row = canvas.querySelector<HTMLElement>(selector);
      if (!row) {
        // The virtual list can recycle the landing cell between two commits. Once
        // airborne, the copy has its own end time and can wait for a replacement.
        if (travel) {
          destination = null;
          return;
        }
        if (destination) return finish();
        if (item && !moving && !item.isConnected) return land();
        if (moving && (item ? !item.isConnected : editor?.textContent !== typed)) lift();
        rows?.track();
        return;
      }
      destination = row;
      if (!moving) return land();
      readyAt = view.performance.now();
      row.dataset.promptLanding = "";
      lift();
    }
    const driftY = rows?.track(travel, drift) ?? 0;
    if (!travel || !place || !layer || !well) return;
    const next = destination.querySelector(BUBBLE)?.getBoundingClientRect();
    if (!next) return;
    const to = { x: next.left - place.left, y: next.top - place.top - driftY };
    if (Math.abs(to.x - bend.to.x) + Math.abs(to.y - bend.to.y) < 0.5) return;
    // The list can refine its estimate after the flight began. What is left of the way bends to
    // the new place on the same clock, from where everything is now.
    const left = unfinished(travel);
    if (left < LANDING_FRACTION) return;
    const start = (axis: "x" | "y") =>
      to[axis] + ((bend.from[axis] - bend.to[axis]) * left + bend.to[axis] - to[axis]) / left;
    bend = { from: { x: start("x"), y: start("y") }, to };
    for (const carrier of carriers) {
      for (const previous of carrier.getAnimations()) previous.cancel();
      shareClock(
        carrier.animate(
          [
            { translate: `${bend.from.x}px ${bend.from.y}px` },
            { translate: `${to.x}px ${to.y}px` },
          ],
          { ...SEND_TIMING, fill: "both" },
        ),
        travel,
      );
    }
  };
  const observer = new MutationObserver(sync);
  // Legend corrects measured offsets with inline styles without inserting new nodes.
  const layout = new MutationObserver((records) => {
    if (
      records.some(
        ({ target }) =>
          target instanceof HTMLElement &&
          (target === viewport ||
            target.parentElement?.hasAttribute("data-timeline-end-space") ||
            target.firstElementChild?.classList.contains("messages-timeline-row-frame")),
      )
    )
      sync();
  });
  if (instant) {
    for (const flight of active.values()) if (flight.surface === surface) flight.cancel();
    if (viewport && !promote)
      carryTranscript(viewport, view.performance.now() + SEND_TIMING.duration);
  }
  if (item) {
    if (viewport) followPrompt(viewport, id, false);
    if (moving) step();
  }
  const reject = () => {
    endDelivery(id);
    cancel();
  };
  if (!moving && !photos.length && !promote) return reject;
  active.set(id, { surface, cancel, sync, clip });
  observer.observe(canvas, { childList: true, characterData: true, subtree: true });
  if (viewport && moving)
    layout.observe(viewport, { attributes: true, attributeFilter: ["style"], subtree: true });
  doc.addEventListener("visibilitychange", cancel, options);
  view.addEventListener("resize", cancel, options);
  view.matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", cancel, options);
  viewport?.addEventListener("wheel", interrupt, options);
  viewport?.addEventListener("touchmove", interrupt, options);
  viewport?.addEventListener(
    "pointerdown",
    (event) => {
      if (event.target === viewport) interrupt();
    },
    options,
  );
  doc.addEventListener(
    "keydown",
    (event) => {
      if (["PageUp", "PageDown", "Home", "End"].includes(event.key)) interrupt();
      else if (event.key === "Enter" && !event.isComposing && !event.shiftKey) cancel();
    },
    options,
  );
  editor?.addEventListener(
    "beforeinput",
    () => {
      // A copy with nowhere to go yet would lie over the new words.
      if (well && !travel) return cancel();
      typing = true;
      clip();
      clearHint();
    },
    options,
  );
  expiry = view.setTimeout(cancel, promote ? PROMOTE_WAIT_MS : WAIT_MS);
  return reject;
}

function liftCard(card: HTMLElement, text: HTMLElement, source: DOMRect): Lift {
  const style = getComputedStyle(card);
  const node = bareCopy(card);
  for (const image of node.querySelectorAll("img")) image.style.visibility = "hidden";
  node.classList.add("prompt-flight-piece");
  node.style.width = `${source.width}px`;
  return {
    node,
    words: placeWords(text, source),
    text: offsetBox(text.getBoundingClientRect(), -source.left, -source.top),
    color: getComputedStyle(text).color,
    card: { border: style.border, radius: style.borderRadius, fill: style.backgroundColor },
  };
}

/** Independent axes share a start time. Glyphs never inherit the surface scale. */
function travelBy(node: HTMLElement, x: number, y: number, straight: boolean) {
  if (x)
    node.animate([{ transform: `translateX(${x}px)` }, { transform: "none" }], {
      ...SEND_TIMING,
      duration: straight ? SEND_TIMING.duration : SEND_ADJUST_MS,
    });
  return node.animate([{ translate: `0px ${y}px` }, { translate: "0px 0px" }], SEND_TIMING);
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
  const match = matchWords(draft.words, placeWords(text, body ?? to, box));
  const straight = !!draft.card;
  const start = straight
    ? source
    : {
        left: source.left + draft.text.left - 12,
        top: source.top + Math.max(0, draft.text.top) - 9,
        width: draft.text.right - draft.text.left + 24,
        height: Math.min(source.height, draft.text.bottom) - Math.max(0, draft.text.top) + 18,
      };
  const shell = makeBox(doc);
  shell.className = "prompt-flight-shell";
  Object.assign(shell.style, {
    width: `${box.width}px`,
    height: `${box.height}px`,
    left: `${box.left}px`,
    top: `${box.top}px`,
    transformOrigin: "top left",
  });
  const ink = shell.cloneNode(false) as HTMLElement;
  ink.className = "prompt-flight-ink";
  const paint = makeBox(doc);
  Object.assign(paint.style, {
    position: "absolute",
    inset: "0",
    // The smoke lies behind its words, and must not fall behind the bubble as well.
    isolation: "isolate",
    border: skin.border,
    borderRadius: skin.borderRadius,
    background: skin.backgroundColor,
  });
  // Muted by the time it lands, if its agent does not have it by then.
  const smoke = bubble.querySelector("[data-sent-smoke]")?.cloneNode() as HTMLElement | undefined;
  if (smoke) {
    paint.dataset.sent = "waiting";
    paint.append(smoke);
  }
  // Two animations on the same transform force an additive composition on the
  // main thread. Give the shell and words identical translation layers instead.
  const width = makeBox(doc);
  Object.assign(width.style, { position: "absolute", inset: "0", transformOrigin: "top left" });
  const height = width.cloneNode(false) as HTMLElement;
  shell.append(width);
  width.append(height);
  height.append(paint);
  const { outer, inner } = dressing(bubble);
  ink.append(outer);
  // What the draft did not show yet appears above the composer only, never over the field.
  const arriving = ink.cloneNode(false) as HTMLElement;
  const { outer: arrivingOuter, inner: arrivingInner } = dressing(bubble);
  arriving.append(arrivingOuter);
  const dx = start.left - box.left;
  const dy = start.top - box.top;
  const travel = travelBy(ink, dx, dy, straight);
  travelBy(shell, dx, dy, straight);
  travelBy(arriving, dx, dy, straight);
  width.animate([{ transform: `scaleX(${start.width / box.width})` }, { transform: "none" }], {
    ...SEND_TIMING,
    duration: straight ? SEND_TIMING.duration : SEND_ADJUST_MS,
  });
  height.animate(
    [{ transform: `scaleY(${start.height / box.height})` }, { transform: "none" }],
    SEND_TIMING,
  );
  const tint = { duration: SEND_ADJUST_MS, easing: SEND_SWAP_EASING };
  paint.animate([{ opacity: 0 }, { opacity: 1 }], tint);
  if (draft.card) {
    // It passes over the cards that stood above it.
    const back = makeBox(doc);
    Object.assign(back.style, {
      position: "absolute",
      inset: "0",
      borderRadius: skin.borderRadius,
      background: "var(--background)",
    });
    height.prepend(back);
    const dash = makeBox(doc);
    Object.assign(dash.style, {
      position: "absolute",
      inset: "0",
      border: draft.card.border,
      borderRadius: draft.card.radius,
      background: draft.card.fill,
    });
    height.append(dash);
    dash.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: SWAP_MS,
      easing: SEND_SWAP_EASING,
      fill: "forwards",
    });
  }

  const landed = (clip?: string, into = inner) => {
    const copy = bareCopy(bubble);
    copy.classList.add("prompt-flight-bubble");
    Object.assign(copy.style, {
      width: `${box.width}px`,
      height: `${box.height}px`,
      left: "0",
      top: "0",
    });
    if (clip !== undefined) copy.style.clipPath = `path("${clip}")`;
    into.append(copy);
    if (bubble.closest('[data-sent="waiting"]')) {
      copy.dataset.sent = "waiting";
      copy
        .querySelector("[data-sent-ink]")
        ?.animate([{ opacity: 1, filter: "grayscale(0)" }, {}], SEND_TIMING);
    }
    if (straight && getComputedStyle(text).color !== draft.color) {
      const old = copy.cloneNode(true) as HTMLElement;
      old.querySelector<HTMLElement>(TEXT)?.style.setProperty("color", draft.color);
      into.append(old);
      old.animate([{ opacity: 1 }, { opacity: 0 }], { ...tint, fill: "forwards" });
      return [copy, old];
    }
    return [copy];
  };
  const shift = { x: source.left - start.left, y: source.top - start.top };
  const swap = {
    duration: SWAP_MS,
    delay: SWAP_MS,
    easing: SEND_SWAP_EASING,
    fill: "both",
  } as const;
  const fadeIn = (node: HTMLElement) => node.animate([{ opacity: 0 }, { opacity: 1 }], swap);
  const typed = (boxes?: readonly Box[]) => {
    const copy = draft.node.cloneNode(true) as HTMLElement;
    copy.style.left = `${shift.x}px`;
    copy.style.top = `${shift.y}px`;
    if (boxes) copy.style.clipPath = `path("${inside(boxes)}")`;
    outer.append(copy);
    // Gone before what replaces it shows, so two texts never lie over each other.
    copy.animate([{ opacity: 1 }, { opacity: 0 }], {
      ...swap,
      duration: SWAP_MS / 2,
      delay: SWAP_MS / 2,
    });
  };
  // Group words with the same displacement. A single unwrapped line needs just one copy.
  const groups = new Map<string, { x: number; y: number; boxes: Box[] }>();
  const leaving = [...match.leaving];
  const wrapped: Box[] = [];
  for (const run of match.runs) {
    const x = run.from.left + shift.x - run.to.left;
    const y = run.from.top + shift.y - run.to.top;
    if (!straight && Math.abs(x) > WRAP_PX) {
      leaving.push(run.from);
      wrapped.push(run.to);
      continue;
    }
    const key = `${Math.round(x)} ${Math.round(y)}`;
    const group = groups.get(key);
    if (group) group.boxes.push(run.to);
    else groups.set(key, { x, y, boxes: [run.to] });
  }
  if (!match.runs.length) {
    typed();
    for (const node of landed(undefined, arrivingInner)) fadeIn(node);
  } else {
    if (leaving.length) typed(leaving);
    const rest = !!match.arriving.length || !!bubble.querySelector(FURNITURE);
    for (const { x, y, boxes } of groups.values()) {
      for (const node of landed(
        groups.size === 1 && !rest && !wrapped.length ? undefined : inside(boxes),
      )) {
        if (Math.abs(x) + Math.abs(y) > 0.5) travelBy(node, x, y, straight);
      }
    }
    if (wrapped.length) for (const node of landed(inside(wrapped), arrivingInner)) fadeIn(node);
    if (rest) {
      const hole = inside(match.runs.map((run) => run.to));
      for (const node of landed(undefined, arrivingInner)) {
        node.style.clipPath = `path(evenodd, "M0 0H${box.width}V${box.height}H0Z${hole}")`;
        fadeIn(node);
      }
    }
  }
  return { shell, ink, arriving, travel };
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
    let closing: Animation | undefined;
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
        (surface.dataset.promptLift === undefined &&
          surface.hasAttribute("data-composer-resting-motion")) ||
        surface.dataset.chatComposerMobileCollapsed === "true" ||
        shell.querySelector("[data-composer-banner-surface]")
      )
        return;
      const current = getComputedStyle(host, "::after").transform;
      // Keep the growing outline outside the new first line, even after pasting a whole file.
      const previousSize = last.blockSize * (current === "none" ? 1 : new DOMMatrix(current).m22);
      const from = Math.max(previousSize, next.blockSize - 8);
      // The field closes behind a sent message, on the same clock. It can shrink in two steps, and
      // then what is left of the way bends to the new size.
      const sent = surface.dataset.promptLift !== undefined && from > next.blockSize;
      const clock = sent && closing?.playState === "running" ? closing : undefined;
      const since = clock?.startTime ?? null;
      const by = (from - next.blockSize) / (clock ? Math.max(0.01, unfinished(clock)) : 1);
      for (const animation of running) animation.cancel();
      const timing = {
        duration: sent ? SEND_TIMING.duration : from > next.blockSize ? FEEDBACK_MS : ADJUST_MS,
        easing: sent ? SEND_TIMING.easing : DISCLOSURE_EASING,
      };
      running = [host, shell.hasAttribute("data-context-row") ? host : shell].map(
        (element, index) =>
          element.animate(
            [{ transform: `scaleY(${1 + by / next.blockSize})` }, { transform: "none" }],
            { ...timing, pseudoElement: index === 0 ? "::after" : "::before" },
          ),
      );
      // The tabs stand on the glass, so they go where its edge goes.
      const tabs = shell.querySelector<HTMLElement>("[data-composer-status-bumps]");
      if (tabs)
        running.push(tabs.animate([{ translate: `0 ${-by}px` }, { translate: "0 0" }], timing));
      if (since !== null) for (const animation of running) animation.startTime = since;
      closing = sent ? running[0] : undefined;
      edges.set(host, { clock: running[0]!, by });
      for (const flight of active.values()) if (flight.surface === surface) flight.clip();
    });
    return () => {
      for (const flight of active.values()) if (flight.surface === surface) flight.cancel();
      cancelAnimationFrame(arm);
      delete surface.dataset.composerReady;
      detach();
      for (const animation of running) animation.cancel();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new draft key resets the observer baseline for the next send animation.
  }, [ref, draftKey]);
}
