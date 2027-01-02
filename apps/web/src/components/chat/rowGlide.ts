import {
  ARRIVE_EASING,
  ARRIVE_MS,
  ADJUST_MS,
  CLOSE_MS,
  DISCLOSURE_EASING,
  FADES_IN,
  FADES_OUT,
  FADE_EASING,
  FADE_IN_MS,
  FADE_OUT_MS,
  FADE_WAIT_MS,
  FEEDBACK_MS,
  GLIDE_EASING,
  GLIDE_MS,
  OPEN_MS,
  MOVE_EASING,
  MOVE_MS,
  glideAt,
  motionPreference,
  moveAt,
} from "~/lib/motion";
import { captureGhost } from "~/lib/pageGhost";
import { LIVE_ACTIVITY_ROW_ID } from "./MessagesTimeline.logic";

export const GLIDE_ID = "row-glide";

/** How long a press takes to scroll what it opened into view, and back. */
const REVEAL_TIMING = { duration: OPEN_MS, easing: GLIDE_EASING };

export const SEND_TIMING = { duration: 240, easing: MOVE_EASING };
/** What changes size or color while a message is on its way. */
export const SEND_ADJUST_MS = 150;
export const SEND_SWAP_EASING = "cubic-bezier(0.23, 1, 0.32, 1)";
/** With less than this of the way to go, what the list changes no longer fits into the rest of it. */
const LATE_FROM = 0.85;
export const FOLLOW_PROMPT = "follow-prompt";

/** How much of a clock's eased way is still to go. */
export const unfinished = (clock: Animation | undefined) =>
  1 - (clock?.effect?.getComputedTiming().progress ?? 0);

/** Starts `follower` with `clock`, also when the clock is still waiting for its first frame. */
export function shareClock(follower: Animation, clock: Animation) {
  if (clock.startTime !== null) follower.startTime = clock.startTime;
  else
    void clock.ready.then(
      () => {
        if (follower.playState !== "idle") follower.startTime = clock.startTime;
      },
      () => {},
    );
}

export function historyCut(distance: number, visible: number) {
  return distance > Math.min(240, Math.floor(visible / 2)) ? distance : 0;
}

/** How far a glide holds its cell from its place at a point of its own clock. */
function glideAtTime(effect: KeyframeEffect, time: number) {
  const frames = effect.getKeyframes();
  const at = (time / Number(effect.getTiming().duration)) * (frames.length - 1);
  if (at >= frames.length - 1) return 0;
  const y = (index: number) => Number.parseFloat(String(frames[index]?.translate).split(" ")[1]!);
  const before = Math.max(0, Math.floor(at));
  return y(before) + (y(before + 1) - y(before)) * Math.max(0, at - before) || 0;
}

/**
 * Sees where the rows are, and tells later where they have come since. The compositor goes on
 * with what it moves while the page is too busy to look again.
 */
export function seePlaces(viewport: HTMLElement) {
  const seen = carriedCells(viewport).flatMap(({ key, cell }) => {
    if (!cell) return [];
    const glides = cell
      .getAnimations()
      .flatMap(({ id, effect, startTime, currentTime }) =>
        id === GLIDE_ID && effect instanceof KeyframeEffect && startTime !== null
          ? [{ effect, began: Number(startTime), at: Number(currentTime) }]
          : [],
      );
    return [{ key, top: cell.getBoundingClientRect().top, glides }];
  });
  return () => {
    const now = performance.now();
    return new Map(
      seen.map(({ key, top, glides }) => [
        key,
        glides.reduce(
          (place, { effect, began, at }) =>
            place + glideAtTime(effect, Math.max(at, now - began)) - glideAtTime(effect, at),
          top,
        ),
      ]),
    );
  };
}

/** Where the rows were seen in the last frame before a flight took them over. */
const seenPlaces = new WeakMap<HTMLElement, ReadonlyMap<string, number>>();
/** Where rows that leave during a flight were seen. They stay there, however the list scrolls. */
const stands = new WeakMap<HTMLElement, number>();
function holdLeaving(viewport: HTMLElement) {
  for (const cell of viewport.querySelectorAll<HTMLElement>("[data-leaving]")) {
    const seen = stands.get(cell);
    const by = seen === undefined ? 0 : seen - cell.getBoundingClientRect().top;
    if (Math.abs(by) >= 0.5) cell.style.top = `${Number.parseFloat(cell.style.top) + by}px`;
  }
}

/** How far the viewport scrolls, without the padding the list adds for a frame to correct itself. */
export function scrollEnd(viewport: HTMLElement) {
  const last = viewport.firstElementChild?.lastElementChild as HTMLElement | null | undefined;
  const pad = last?.ariaHidden && last.style.overflowAnchor === "none" ? last.offsetHeight : 0;
  return viewport.scrollHeight - pad - viewport.clientHeight;
}

/** What moves with a prompt: the Legend cells, and the queue, which stands under the list and scrolls with it. */
const carriedCells = (viewport: HTMLElement) => [
  ...Array.from(viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]"), (row) => ({
    key: row.dataset.timelineRowId!,
    cell: row.closest(".messages-timeline-row-frame")?.parentElement,
  })),
  ...Array.from(viewport.querySelectorAll<HTMLElement>("li[data-queued-message-id]"), (cell) => ({
    key: `queue:${cell.dataset.queuedMessageId}`,
    cell,
  })),
];

export function carriedPlaces(viewport: HTMLElement) {
  const places = new Map<string, number>();
  for (const { key, cell } of carriedCells(viewport))
    if (cell) places.set(key, cell.getBoundingClientRect().top);
  return places;
}

/**
 * The way down from history. A screen of rows that races past would be all there is to see, and
 * the message crosses it. A copy of what was in view fades out instead, as the end fades in under
 * it, and both only go up by what the message needs, like any send from the end.
 */
function leaveHistory(viewport: HTMLElement, visible: number) {
  const { left, top, width } = viewport.getBoundingClientRect();
  const cells = carriedCells(viewport).flatMap(({ cell }) => cell ?? []);
  const ghost = captureGhost(viewport, cells, "1", new DOMRect(left, top, width, visible));
  if (!ghost) return;
  ghost.node.style.maskImage = getComputedStyle(viewport).maskImage;
  ghost.cover(viewport);
  const swap = [
    ghost.node.animate(FADES_OUT, { duration: FADE_OUT_MS, easing: FADE_EASING, fill: "both" }),
    // The rows and the queue under them.
    ...[...new Set(cells.map((cell) => cell.parentElement!))].map((part) =>
      part.animate(FADES_IN, {
        duration: FADE_IN_MS,
        delay: FADE_WAIT_MS,
        easing: FADE_EASING,
        fill: "both",
      }),
    ),
  ];
  for (const fade of swap) fade.pause();
  let leave: Animation | undefined;
  let from = 0;
  let to = 0;
  return {
    /** Goes up by as much as the rows. A late change bends what is left of the way. */
    go(by: number, clock?: Animation) {
      if (leave && Math.abs(by + to) < 0.5) return;
      const left = Math.max(0.01, unfinished(leave));
      from = leave ? from + ((to + by) * (1 - left)) / left : 0;
      to = -by;
      leave?.cancel();
      leave = ghost.node.animate([{ translate: `0px ${from}px` }, { translate: `0px ${to}px` }], {
        ...SEND_TIMING,
        fill: "both",
      });
      if (clock) shareClock(leave, clock);
      else leave.pause();
    },
    play() {
      for (const move of [leave, ...swap]) move?.play();
    },
    remove() {
      for (const fade of swap) fade.cancel();
      ghost.node.remove();
    },
  };
}

/**
 * A prompt has to capture the old layout even after a long idle period, when the live
 * observer is asleep. Translate the Legend cells (their contents are paint-contained).
 * Reused cells are always matched by message ID, never by position in the virtual list.
 */
export function holdPromptRows(
  viewport: HTMLElement,
  edge: number,
  id: string,
  follow: boolean,
  cuts = follow,
  places = carriedPlaces(viewport),
) {
  const end = scrollEnd(viewport);
  const gap = Math.max(0, end - viewport.scrollTop);
  const visible = Math.max(0, edge - viewport.getBoundingClientRect().top);
  const cut = cuts ? historyCut(gap, visible) : 0;
  const history = cut ? leaveHistory(viewport, visible) : undefined;
  const cells = () => carriedCells(viewport);
  const from = new Map([...places].map(([key, top]) => [key, top - cut]));
  const effects = new Map<HTMLElement, { animation: Animation; distance: number; whole: number }>();
  for (const { cell } of cells()) {
    for (const animation of cell?.getAnimations() ?? []) {
      if (animation.id === GLIDE_ID) animation.cancel();
    }
  }
  viewport.dataset.promptScroll = id;
  seenPlaces.set(viewport, places);
  const owns = () => viewport.dataset.promptScroll === id;
  // What the list changes late goes over all it holds, the message too, and may outlast the flight.
  const late: { by: number; moves: Animation[] }[] = [];
  const lateLeft = () =>
    late.reduce(
      (sum, { by, moves }) =>
        sum + (moves[0]?.playState === "running" ? by * unfinished(moves[0]) : 0),
      0,
    );
  const moveLate = (by: number, flight: readonly HTMLElement[], absorbed: number) => {
    const parts = new Set(cells().flatMap(({ cell }) => cell?.parentElement ?? []));
    // The fixed copies sit outside the scroller. Give them the same layout shift and
    // compositor animation as the list, even when the page misses the last frame.
    for (const part of flight) {
      part.style.top = `${-absorbed - by}px`;
      parts.add(part);
    }
    late.push({
      by,
      moves: Array.from(parts, (part) =>
        part.animate([{ translate: `0px ${by}px` }, { translate: "0px 0px" }], {
          duration: MOVE_MS,
          easing: MOVE_EASING,
          // What is added to another move runs on the page, and stalls whenever it does.
          composite: lateLeft() === 0 ? "replace" : "add",
        }),
      ),
    });
  };
  const track = (clock?: Animation, flight: readonly HTMLElement[] = []) => {
    const absorbed = late.reduce((sum, { by }) => sum + by, 0);
    const lateBy = lateLeft() - absorbed;
    if (!owns()) return lateBy;
    const left = Math.max(0.01, unfinished(clock));
    const nextEnd = scrollEnd(viewport);
    if (follow && Math.abs(viewport.scrollTop - nextEnd) > 0.5) viewport.scrollTop = nextEnd;
    holdLeaving(viewport);
    history?.go(nextEnd - end - absorbed, clock);
    const placed = cells();
    const measured = placed.flatMap(({ cell, key }) => {
      if (!cell || key === id) return [];
      const before = from.get(key);
      const old = effects.get(cell);
      if (before === undefined && !cut && !old) return [];
      const held = old ? old.distance * unfinished(old.animation) : 0;
      const whole =
        before === undefined
          ? cut
            ? nextEnd - end - absorbed
            : 0
          : before - cell.getBoundingClientRect().top + held + lateBy;
      if (Math.abs(whole) >= visible)
        return [{ cell, whole: 0, distance: 0, old, change: undefined }];
      // An early change bends what is left of the way. Only a row that was not here yet joins midway.
      const change = before === undefined && !old ? undefined : whole - (old?.whole ?? 0);
      const distance = change === undefined ? whole : (old?.distance ?? 0) + change / left;
      return [{ cell, whole, distance, old, change }];
    });
    const changes = measured.flatMap(({ change }) => change ?? []);
    const by = changes[0] ?? 0;
    if (
      clock &&
      left < LATE_FROM &&
      Math.abs(by) >= 1 &&
      changes.every((change) => Math.abs(change - by) < 1)
    ) {
      moveLate(by, flight, absorbed);
      for (const row of measured) {
        if (row.change === undefined && row.whole === 0) continue;
        row.whole -= by;
        row.distance = row.change === undefined ? row.whole : (row.old?.distance ?? 0);
      }
    }
    // A row over the message that was not there yet goes with its neighbor: the line a turn folds
    // to as the message leaves, or history that comes into view.
    if (!cut) {
      const layoutTop = (cell: HTMLElement) => Number.parseFloat(cell.style.top);
      const prompt = placed.find(({ key }) => key === id)?.cell;
      const over = prompt
        ? placed
            .flatMap(({ cell, key }) =>
              cell && layoutTop(cell) < layoutTop(prompt) ? [{ cell, seen: from.has(key) }] : [],
            )
            .sort((a, b) => layoutTop(a.cell) - layoutTop(b.cell))
        : [];
      for (const [index, { cell, seen }] of over.entries()) {
        if (seen) continue;
        const beside =
          over.slice(0, index).findLast((row) => row.seen) ??
          over.slice(index).find((row) => row.seen);
        const lead = measured.find((row) => row.cell === beside?.cell);
        if (!lead) continue;
        const joined = measured.findIndex((row) => row.cell === cell);
        if (joined >= 0) measured.splice(joined, 1);
        const { whole, distance } = lead;
        measured.push({ cell, whole, distance, old: effects.get(cell), change: undefined });
      }
    }
    for (const { cell, whole, distance, old } of measured) {
      if (Math.abs(whole - (old?.whole ?? 0)) < 0.5) continue;
      old?.animation.cancel();
      effects.delete(cell);
      if (Math.abs(distance) < 0.5) continue;
      const animation = cell.animate(
        [{ translate: `0px ${distance}px` }, { translate: "0px 0px" }],
        { ...SEND_TIMING, id: GLIDE_ID, fill: "both" },
      );
      if (!clock) animation.pause();
      else shareClock(animation, clock);
      effects.set(cell, { animation, distance, whole });
    }
    return lateBy;
  };
  return {
    track,
    play() {
      if (!owns()) return;
      history?.play();
      for (const { animation } of effects.values()) animation.play();
    },
    finish(interrupted: boolean) {
      if (owns()) {
        if (interrupted) {
          // What the reader looks at stays there: the first row in view.
          const top = viewport.getBoundingClientRect().top;
          let anchor: { distance: number; animation: Animation } | undefined;
          let first = Number.POSITIVE_INFINITY;
          for (const [cell, effect] of effects) {
            const box = cell.getBoundingClientRect();
            if (!cell.isConnected || box.bottom <= top || box.top >= first) continue;
            first = box.top;
            anchor = effect;
          }
          const rest = lateLeft();
          for (const { moves } of late) for (const move of moves) move.cancel();
          viewport.scrollTop -=
            rest + (anchor ? anchor.distance * unfinished(anchor.animation) : 0);
        }
        delete viewport.dataset.promptScroll;
      }
      for (const { animation } of effects.values()) animation.cancel();
      effects.clear();
      history?.remove();
    },
  };
}

// A fold can clamp the new offset before the browser delivers the replay's scroll event.
const replayOffsets = new WeakMap<HTMLElement, number>();
export function advanceReplayScroll(viewport: HTMLElement, distance: number) {
  const from = viewport.scrollTop;
  viewport.scrollTop = from + distance;
  // Several advances can precede one measurement. A temporary clamp between them
  // must not discard the distance already travelled.
  const previous = replayOffsets.get(viewport) ?? from;
  replayOffsets.set(viewport, Math.max(previous, from) + (viewport.scrollTop - from));
}

/** The list can scroll a frame or two after it grew. A later scroll belongs to something else. */
const PIN_WAIT_MS = 120;
/** Frames watched after the list last changed. */
const WATCHED_FRAMES = 3;
const READER_SCROLL_MS = 200;
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
  "Spacebar",
]);

/** Whether a key scrolls the transcript, and nothing that has the focus in it. */
function scrollsPage({ key, target }: KeyboardEvent, viewport: Element) {
  if (!SCROLL_KEYS.has(key) || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.matches("input, textarea, select")) return false;
  if ((key === " " || key === "Spacebar") && target.closest("button, a, summary, [role]"))
    return target === viewport;
  for (let node: Element | null = target; node && node !== viewport; node = node.parentElement)
    if (
      node.scrollHeight > node.clientHeight + 1 &&
      /auto|scroll/.test(getComputedStyle(node).overflowY)
    )
      return false;
  return true;
}

/** How far a hand moves the pointer between two presses in one place. */
const SAME_PLACE_PX = 3;
const FRAME_MS = 17;
/** From a change to the frame that shows it, once the page is done with the change. */
const NEXT_PAINT_MS = 8;
const LONGEST_STALL_MS = 250;
const PROBE_DEPTH = 64;
/** Room a row keeps under what it holds. */
const ROW_PADDING = 24;
/** What the button to the end takes above the composer. It comes up when a press leaves the end. */
const TO_END_ROOM = 36;
/** Rows can lie over each other by this much of their padding and still show no text twice. */
const ROW_SEAM = 6;
/** Rows start below the list's header, so one can still be in view a little above zero. */
const LIST_HEADER_ROOM = 120;
/** How long a line that another takes the place of has to go, before that one shows. */
const SIGN_OUT_MS = 80;
/** What a row still shows over the composer's edge as it leaves the view. */
const ROW_EDGE = 8;

/** The list parks containers it does not use far above the first row. */
const PARKED_TOP = -1_000_000;

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Placed {
  readonly id: string;
  readonly cell: HTMLElement;
  readonly top: number;
}

const isSamePlace = ({ clientX, clientY }: MouseEvent, { x, y }: Point) =>
  Math.hypot(clientX - x, clientY - y) <= SAME_PLACE_PX;

/** One stretch of a row's way. A way that bends midway holds what is left of the earlier ones. */
interface Stretch {
  readonly from: number;
  readonly to: number;
  /** When it set off, by the clock of the animation that draws it. */
  readonly began: number;
  readonly duration: number;
  readonly eased: (part: number) => number;
}

const offsetAt = (way: readonly Stretch[], time: number) =>
  way.reduce((sum, { from, to, began, duration, eased }) => {
    const part = (time - began) / duration;
    return part >= 1 ? sum : sum + from + (to - from) * eased(part);
  }, 0);

/** What is left of a way, by a clock that starts at `time`. */
const restOf = (way: readonly Stretch[], time: number) =>
  way.flatMap((stretch) =>
    time - stretch.began < stretch.duration ? { ...stretch, began: stretch.began - time } : [],
  );

/** Fine enough that a bent way is drawn as smoothly as an eased one, at 120 frames a second. */
const STRETCH_FRAME_MS = 8;

/** Lets everything that waits go in the same frame. */
const startPaused = (moves: readonly Animation[]) => {
  for (const move of moves)
    if (move.playState === "paused") move.startTime = move.timeline?.currentTime ?? null;
};

/** Cuts off the foot of a cell. The other sides leave room for focus rings and menus. */
const coveredBy = (height: number) => `inset(-200px -200px ${height}px)`;

const bubbleTop = (node: Element) =>
  (
    node.querySelector("[data-user-message-bubble], [data-queued-message-bubble]") ?? node
  ).getBoundingClientRect().top;

/** Where a message that waited under the list was, once it is one of its rows. */
function sentFrom({ id, cell }: Placed, waited: ReadonlyMap<string, number>) {
  const from = waited.get(id);
  return from === undefined
    ? undefined
    : from - (bubbleTop(cell) - cell.getBoundingClientRect().top);
}

/** Says that something else carries the transcript for a while, so the rows hold still in it. */
export function carryTranscript(scrollNode: HTMLElement, until: number) {
  scrollNode.dataset.carriedUntil = String(until);
}

/**
 * Carries transcript rows from where they were seen to where the list has put them, which it does
 * once and at once. What arrives while rows still move bends that motion. A reader's own scrolling
 * and an opening thread land where they are.
 */
export function createRowGlide(
  viewport: HTMLElement,
  {
    isLive,
    keepEnd = isLive,
    onPress,
    onRelease,
    replay = false,
    transcript = () => null,
  }: {
    readonly isLive: () => boolean;
    readonly keepEnd?: () => boolean;
    readonly onPress?: (row: string, opening: boolean) => void;
    /** What was pressed has settled, or the reader moved on. */
    readonly onRelease?: () => void;
    readonly replay?: boolean;
    /** Which transcript the list shows. One list shows every thread in turn. */
    readonly transcript?: () => string | null;
  },
): () => void {
  const doc = viewport.ownerDocument;
  const view = doc.defaultView!;
  let tops = new Map<string, number>();
  let wait: Placed | undefined;
  let waitOpacity = 1;
  let queued: ReadonlyMap<string, number> = new Map();
  const shown = new WeakMap<HTMLElement, string>();
  // Querying every cell's animations between writes forces layout on long tool panels.
  type Travel = { readonly way: readonly Stretch[]; readonly laid: boolean };
  const glides = new WeakMap<HTMLElement, Map<Animation, Travel>>();
  const track = (cell: HTMLElement, glide: Animation, travel: Travel) => {
    const active = glides.get(cell) ?? new Map<Animation, Travel>();
    active.set(glide, travel);
    glides.set(cell, active);
    const remove = () => active.delete(glide);
    glide.oncancel = remove;
    glide.onfinish = remove;
  };
  /**
   * How far a glide is by the time what is laid out now shows. The compositor draws it, and goes on
   * while the page works. By the page's clock each new line would hold the rows still for a frame.
   */
  let late = 0;
  const drawnTime = (glide: Animation, { laid }: Travel) =>
    Number(glide.currentTime) + (laid || glide.startTime === null ? 0 : late);
  /**
   * Sends a cell on its way, along with what is left of the one it is on. Both are drawn as one
   * animation. Added to each other they would run on the page, and stall whenever it is busy.
   */
  const slide = (cell: HTMLElement, added: readonly Stretch[]) => {
    const way = [...added];
    for (const [glide, travel] of glides.get(cell) ?? []) {
      if (travel.laid) continue;
      if (glide.currentTime !== null) way.push(...restOf(travel.way, drawnTime(glide, travel)));
      glides.get(cell)!.delete(glide);
      glide.cancel();
    }
    const duration = Math.max(...way.map((stretch) => stretch.began + stretch.duration));
    const steps = Math.ceil(duration / STRETCH_FRAME_MS);
    const glide = cell.animate(
      Array.from({ length: steps + 1 }, (_, step) => ({
        // Its end belongs to it: past that, nothing holds the cell from its place.
        translate: `0px ${offsetAt(way, step < steps ? (duration * step) / steps : duration - 0.01)}px`,
      })),
      { duration, id: GLIDE_ID },
    );
    track(cell, glide, { way, laid: false });
    return glide;
  };
  // A fold can take space from the end, but never from the reader's scroll position.
  let endSpace: HTMLElement | null = null;
  // Messages that wait under the rows stay where they are when a row shrinks: the room is over them.
  let queueBox: HTMLElement | null = null;
  let slack = 0;
  const reserve = (amount: number) => {
    if (!endSpace || amount === slack) return;
    if (!slack)
      queueBox =
        toggle || !viewport.querySelector("[data-queued-message-id]")
          ? null
          : (endSpace.previousElementSibling as HTMLElement | null);
    const room = amount ? `${amount}px` : "";
    if (queueBox) queueBox.style.marginTop = room;
    else endSpace.style.paddingBottom = room;
    slack = amount;
  };
  /** Gives back what the reader has scrolled away from, and what `filled` of it rows now take. */
  const trim = (filled = 0) => {
    if (!slack) return;
    const gap = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    reserve(Math.max(0, slack - Math.max(Math.floor(gap), Math.round(filled))));
  };
  let height = 0;
  let frame = "";
  let scroll = viewport.scrollTop;
  // Growth the list has not scrolled for yet.
  let owed = 0;
  let owedUntil = 0;
  let sentUntil = 0;
  let readerUntil = 0;
  type Toggle = {
    row: string;
    trigger: Element;
    opening: boolean;
    /** What draws its own foot, and grows with what it holds. */
    card: Element | null;
    /** Whether what opens ends its row. In the middle of one it keeps its own clock. */
    last: boolean;
    /** The row that stood under the pressed one. */
    below: string | undefined;
    /** Where the composer covers the rows. */
    bottom: number;
    top: number;
    offset: number;
    instant: boolean;
    /** The press turned around what the one before it still had on the way. */
    turned: boolean;
    /** What earlier presses of it scrolled into view, which closing can take back. */
    given: number;
    /** Room to leave over the opener. */
    head: number;
    /** The way the page scrolls. Each part of it has a clock that starts with the rows it is for. */
    reveal: { to: number; now: number; parts: { by: number; clock: Animation }[] };
  };
  let toggle: Toggle | undefined;
  // Scroll offsets round to device pixels. Reusing the requested position stops a
  // half-pixel rounding error from becoming the next press's starting point.
  let lastPress:
    | {
        trigger: Element;
        top: number;
        revealed: number;
        /** Where the pointer pressed it. */
        at: Point | undefined;
      }
    | undefined;
  let pressedCell: HTMLElement | null = null;
  // What the list took out, still as it was drawn.
  let left: { readonly row: HTMLElement; readonly cell: HTMLElement }[] = [];
  // A box that scrolls in a row starts over when that row is put back to fade.
  const innerScroll = new WeakMap<Element, number>();
  const wordStarts = new WeakMap<Element, number>();
  let watched = 0;
  let afterLayout: "idle" | "ready" | "corrected" | "deferred" = "idle";
  let rechecking = false;
  let cuts: Animation[] = [];
  let showing = transcript();
  /** Nothing seen in one transcript says where to hold the next. */
  const startOver = () => {
    if (transcript() === showing) return;
    showing = transcript();
    lastPress = undefined;
    releasePress();
    tops.clear();
    queued = new Map();
    left = [];
    wait = undefined;
    height = 0;
    owed = 0;
    reserve(0);
    scroll = viewport.scrollTop;
  };

  const read = () => {
    const rows: Placed[] = [];
    for (const row of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
      const cell = row.closest(".messages-timeline-row-frame")?.parentElement;
      const top = cell ? Number.parseFloat(cell.style.top) : Number.NaN;
      if (cell && top > PARKED_TOP) rows.push({ id: row.dataset.timelineRowId!, cell, top });
    }
    return rows.sort((a, b) => a.top - b.top);
  };

  /** The messages waiting under the last row, by the id their row will have. */
  const readQueue = (list: Element | null | undefined) => {
    const messages = viewport.querySelectorAll<HTMLElement>("[data-queued-message-id]");
    const listTop = messages.length > 0 && list ? list.getBoundingClientRect().top : 0;
    return new Map(
      Array.from(messages, (message) => {
        // The card's painted top includes its own glide. Feeding it back as layout can
        // keep moving the card and rewriting the preceding row's clip before paint.
        const parent = message.offsetParent ?? viewport;
        const top = parent.getBoundingClientRect().top + parent.clientTop - parent.scrollTop;
        const bubble = message.querySelector("[data-queued-message-bubble]");
        const inset = bubble
          ? bubble.getBoundingClientRect().top - message.getBoundingClientRect().top
          : 0;
        return [message.dataset.queuedMessageId!, top + message.offsetTop + inset - listTop];
      }),
    );
  };

  /** How far earlier glides still hold a cell from its place. */
  const underway = (cell: HTMLElement) => {
    let by = 0;
    const active = glides.get(cell);
    if (!active) return 0;
    for (const [glide, travel] of active)
      if (glide.currentTime !== null) by += offsetAt(travel.way, drawnTime(glide, travel));
    return by;
  };

  // A panel can grow again before the row below it has finished making room. Follow
  // the sum of that row's glides instead of starting a second, slower reveal.
  type RevealLine = { line: HTMLElement; room: number };
  const openings = new Map<HTMLElement, { edge: HTMLElement; gap: number; lines?: RevealLine[] }>();
  // A group can grow again as more agents join. Reveal a line only once its whole box fits.
  const revealLines = (lines: RevealLine[] | undefined, over: number) => {
    if (!lines) return;
    for (const { line, room } of lines) {
      if (room < over || !line.style.opacity) continue;
      line.style.opacity = "";
      line.animate(FADES_IN, { duration: 100, easing: ARRIVE_EASING });
    }
  };
  const uncovers = new WeakMap<HTMLElement, Animation>();
  let openingFrame: number | undefined;
  const revealOpenings = () => {
    openingFrame = undefined;
    for (const [cell, { edge, gap, lines }] of openings) {
      const over = underway(cell) - underway(edge) - gap;
      revealLines(lines, cell.isConnected && edge.isConnected ? Math.max(0, over) : 0);
      if (over > 0 && cell.isConnected && edge.isConnected) cell.style.clipPath = coveredBy(over);
      else {
        cell.style.clipPath = "";
        openings.delete(cell);
      }
    }
    if (openings.size) openingFrame = view.requestAnimationFrame(revealOpenings);
  };
  const clearOpenings = () => {
    if (openingFrame !== undefined) view.cancelAnimationFrame(openingFrame);
    openingFrame = undefined;
    for (const [cell, { lines }] of openings) {
      cell.style.clipPath = "";
      for (const { line } of lines ?? []) line.style.opacity = "";
    }
    openings.clear();
  };

  /**
   * Lets the panel of the pressed row take its new height at once, for the rows to travel over. The
   * list hears of it a frame later, so the row shows no more than the list has made room for.
   */
  const carryPanel = (cell: HTMLElement | null, room?: number) => {
    if (pressedCell) {
      pressedCell.querySelector("[data-leaving]")?.remove();
      delete pressedCell.dataset.carries;
    }
    pressedCell = cell;
    if (!cell) return;
    cell.style.setProperty("--row-room", `${room ?? cell.getBoundingClientRect().height}px`);
    cell.dataset.carries = "";
  };

  // What a second press on the same row stopped, until the list has laid out where it goes now.
  const stopped: Animation[] = [];
  const stopRows = () => {
    for (const animation of viewport.getAnimations({ subtree: true })) {
      if (animation.id !== GLIDE_ID || animation.playState !== "running") continue;
      const { effect } = animation;
      if (!(effect instanceof KeyframeEffect)) continue;
      if (effect.getKeyframes().some((frame) => "opacity" in frame)) continue;
      // A pause alone takes effect a frame later.
      const { currentTime } = animation;
      animation.pause();
      animation.currentTime = currentTime;
      stopped.push(animation);
    }
  };
  const goOn = () => {
    for (const animation of stopped.splice(0))
      if (animation.playState === "paused") animation.play();
  };

  // The frame in which what was laid out a frame earlier starts to move.
  let starting: number | undefined;
  const releasePress = () => {
    for (const cut of cuts) cut.cancel();
    cuts = [];
    carryPanel(null);
    goOn();
    if (!toggle) return;
    for (const { clock } of toggle.reveal.parts) clock.cancel();
    toggle = undefined;
    delete viewport.dataset.foldAnchored;
    onRelease?.();
  };

  // The list can publish the new scroll range and the next cell's position in different
  // frames. Keep the displayed edges together until both measurements have landed.
  const shiftUntilLayout = (cell: HTMLElement, by: number, height?: number) => {
    if (height === undefined && Math.abs(by) <= 0.5) return;
    // A height animation can advance before the list measures again. Subtract
    // the actual box height in CSS to keep its foot fixed between reports.
    const translate = height === undefined ? `0px ${by}px` : `0px calc(${height + by}px - 100%)`;
    cuts.push(cell.animate([{ translate }, { translate }], { fill: "both" }));
  };

  /** Where the pressed row's new content ends, or what the pressed card holds. */
  const openedEnd = (pressed: Toggle, rows: readonly Placed[]) => {
    if (pressed.card) return pressed.card.getBoundingClientRect().bottom;
    if (!pressed.last) {
      const panel = doc.getElementById(pressed.trigger.getAttribute("aria-controls") ?? "");
      return (panel ?? pressed.trigger).getBoundingClientRect().bottom;
    }
    const container = rows[0]!.cell.parentElement!.getBoundingClientRect().top;
    const tail = rows.at(-1)!;
    const below = rows.find(({ id }) => id === pressed.below);
    return container + (below?.top ?? tail.top + tail.cell.offsetHeight);
  };

  /**
   * How far the press has scrolled by now. What opens under the composer comes up, no further than
   * takes the opener to the top. A close gives that back where the rows would end short of the view.
   */
  const revealed = (pressed: Toggle, to: number) => {
    const { reveal } = pressed;
    // What grows by itself is followed as it grows.
    if (pressed.instant || pressed.card || !pressed.last || motionPreference(viewport) !== "full")
      Object.assign(reveal, { to, now: to });
    else {
      // A later measurement adds its own part, as it does to the rows.
      if (Math.abs(to - reveal.to) > 0.5) {
        const clock = viewport.animate([], { ...REVEAL_TIMING, fill: "both" });
        clock.pause();
        reveal.parts.push({ by: to - reveal.to, clock });
        reveal.to = to;
      }
      reveal.now = reveal.to;
      for (const { by, clock } of reveal.parts)
        reveal.now -= by * (1 - (clock.effect?.getComputedTiming().progress ?? 0));
    }
    return reveal.now;
  };

  /** What opens at once is drawn a frame before the list makes room for it. */
  const cutToRoom = (rows: readonly Placed[], held: Placed | undefined) => {
    rows.forEach(({ cell, top }, index) => {
      if (cell === held?.cell) return;
      const next = rows[index + 1];
      const over = next ? cell.getBoundingClientRect().height - (next.top - top) : 0;
      if (over < 1) return;
      const clipPath = coveredBy(over);
      cuts.push(cell.animate([{ clipPath }, { clipPath }], PIN_WAIT_MS));
    });
  };

  /** Puts back what the list took out, as it was drawn, to leave from `place`. */
  const putBack = (list: Element, { row, cell }: (typeof left)[number], place: number) => {
    delete row.dataset.timelineRowId;
    cell.dataset.leaving = "";
    cell.ariaHidden = "true";
    cell.inert = true;
    cell.style.top = `${place}px`;
    // Reattaching cancels the word fades. Hold their last frame during the row's exit.
    const now = view.performance.now();
    for (const word of row.querySelectorAll<HTMLElement>("[data-revealing] .stream-word")) {
      const age = now - (wordStarts.get(word) ?? now);
      word.style.animationDelay = `-${Math.max(0, age)}ms`;
    }
    list.append(cell);
    for (const box of cell.querySelectorAll("[data-bottom-stick-viewport]"))
      box.scrollTop = innerScroll.get(box) ?? 0;
  };
  // The live heading reserves the width of the icon and its gap. The summary does not.
  const foldLabel = (cell: HTMLElement, entering: boolean) => {
    const row = cell.querySelector<HTMLElement>('[data-timeline-row-kind="turn-fold"]');
    if (entering && row) {
      row.style.animation = "none";
      row.animate(FADES_IN, { duration: 60, delay: 60, easing: ARRIVE_EASING, fill: "backwards" });
    }
    const label = entering
      ? row?.querySelector("button")
      : cell.querySelector("[data-working-label]");
    label?.animate(
      entering
        ? [{ translate: "1.5rem 0" }, { translate: "0 0" }]
        : [{ translate: "0 0" }, { translate: "-1.5rem 0" }],
      { duration: FEEDBACK_MS, easing: MOVE_EASING },
    );
  };
  const fadeOut = (cell: HTMLElement, duration: number, easing: string) => {
    const fade = cell.animate(FADES_OUT, {
      duration,
      easing,
      fill: "forwards",
    });
    fade.onfinish = () => cell.remove();
  };

  const settle = () => {
    late =
      NEXT_PAINT_MS +
      Math.min(
        LONGEST_STALL_MS,
        Math.max(0, view.performance.now() - Number(doc.timeline.currentTime)),
      );
    settleRows();
    late = 0;
  };
  const settleRows = () => {
    startOver();
    const now = view.performance.now();
    const rows = read();
    for (const cut of cuts) cut.cancel();
    cuts = [];
    const nextHeight = Number.parseFloat(rows[0]?.cell.parentElement?.style.height ?? "0") || 0;
    const nextFrame = `${viewport.clientWidth} ${viewport.clientHeight}`;
    const resized = nextFrame !== frame;
    const before = tops;
    if (
      toggle &&
      (resized ||
        viewport.dataset.promptScroll !== undefined ||
        toggle.trigger.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId !==
          toggle.row ||
        !viewport.contains(toggle.trigger))
    )
      releasePress();
    const toggled = toggle !== undefined;
    if (replay) {
      const advanced = replayOffsets.get(viewport);
      if (advanced !== undefined) {
        if (now >= readerUntil && isLive()) scroll = Math.max(scroll, advanced);
        replayOffsets.delete(viewport);
      }
    }
    // A brief step may have taken over the wait and still be drawing its outgoing copy.
    const previousWait = wait;
    const tail = rows.at(-1);
    // A fresh, delayed wait can already sit below the row that took over the old one.
    const inserted = rows.at(-2);
    const thinking = tail?.cell.querySelector('[data-timeline-row-kind="thinking"]');
    const receiver = thinking ? inserted : tail;
    const overlay = receiver?.cell.querySelector<HTMLElement>(".timeline-reply-wait");
    const previousOpacity = waitOpacity;
    waitOpacity = overlay ? Number(view.getComputedStyle(overlay).opacity) : 1;
    wait = overlay ? receiver : thinking ? tail : undefined;
    const delivered = rows.findIndex((row) => queued.has(row.id) && !before.has(row.id));
    const carryingWait =
      delivered < 0 &&
      previousWait !== undefined &&
      wait !== undefined &&
      (!!overlay || !thinking?.hasAttribute("data-waits"));
    const openingAboveWait = carryingWait && (!!overlay || (inserted && !before.has(inserted.id)));
    const takesOver = carryingWait && !!overlay && wait?.id !== previousWait?.id;
    const chasing = replay && !toggled;
    // Changes wholly above the reader change scroll coordinates, not follow speed.
    const replayAnchor =
      chasing && scroll > 0 && !resized && now >= readerUntil && isLive()
        ? rows.findLast(({ id }) => (before.get(id) ?? Infinity) <= scroll)
        : undefined;
    const correction = replayAnchor ? replayAnchor.top - before.get(replayAnchor.id)! : 0;
    const previousSlack = slack;
    const delta = nextHeight - height;
    let brought = 0;
    if (viewport.dataset.promptScroll !== undefined) reserve(0);
    else if (slack || delta < 0 || toggle) {
      if (!endSpace?.isConnected) {
        endSpace = viewport.querySelector("[data-timeline-end-space]");
        slack = 0;
      }
      if (toggle && endSpace) {
        // A header that was open at the end can lose its scroll range on close, or to a composer
        // that rests once the press takes its focus.
        // Keep just the missing room until the next press or reader scroll uses it.
        const top = toggle.trigger.getBoundingClientRect().top;
        const target = viewport.scrollTop + top - toggle.top;
        const edge =
          endSpace.getBoundingClientRect().bottom -
          viewport.getBoundingClientRect().bottom +
          viewport.scrollTop -
          slack;
        const short = target > 0 ? Math.max(0, Math.round(target - edge)) : 0;
        if (!toggle.opening) {
          const before = toggle.reveal.now;
          brought = revealed(toggle, -Math.min(short, toggle.given)) - before;
        }
        reserve(Math.max(0, short + Math.min(0, Math.round(toggle.reveal.now))));
      } else if (resized || now < readerUntil || !isLive()) {
        // The list follows its end here too. Room that stayed would move on with it, and grow with
        // each fold, so that the reader could scroll on into nothing.
        const first = rows.findLast(({ id }) => (before.get(id) ?? Infinity) <= scroll);
        trim(delta - (first ? first.top - before.get(first.id)! : 0));
      } else if (!keepEnd()) reserve(0);
      else if (endSpace && scroll > 0) {
        // Locate the first visible row in the old layout. Its panel may already be shorter.
        const first = [...before].findLast(([, top]) => top <= scroll)?.[0];
        const anchor = rows.find(({ id }) => id === first || (before.get(id) ?? -1) >= scroll);
        const shift = anchor ? Math.min(0, anchor.top - before.get(anchor.id)!) : 0;
        const seen = viewport.getBoundingClientRect();
        const lastRow = rows[0]?.cell.parentElement?.getBoundingClientRect().bottom ?? seen.top;
        const edge =
          endSpace.getBoundingClientRect().bottom - seen.bottom + viewport.scrollTop - slack;
        const place = Math.max(0, scroll + shift);
        // Everything that was on screen can fold or shrink at once. Holding on would show nothing.
        const holds =
          anchor !== undefined &&
          lastRow - seen.top + viewport.scrollTop - place >= viewport.clientHeight / 3;
        const floor = holds ? place : 0;
        reserve(Math.max(0, Math.round(floor - edge)));
        // A departing cell can still add scrollable overflow beyond the real end.
        const ceiling = Math.max(floor, edge);
        if (viewport.scrollTop < floor) viewport.scrollTop = floor;
        else if (previousSlack && viewport.scrollTop > ceiling) viewport.scrollTop = ceiling;
      } else reserve(0);
    }
    const grown = delta + slack - previousSlack;
    // The browser may already have clamped to a smaller, estimated fold. Write the
    // measured position before paint, even if new rows arrived in the same commit.
    if (correction) viewport.scrollTop = scroll + correction;
    const pressed = toggle && rows.find((row) => row.id === toggle?.row);
    let movingFoot: Placed | undefined;
    if (toggle && pressed) {
      const top = toggle.trigger.getBoundingClientRect().top;
      const box = pressed.cell.getBoundingClientRect();
      const clip = pressed.cell.querySelector('[data-glide="grow"], [data-glide="shrink"]');
      const follows =
        Math.abs(top - box.top - toggle.offset) > 0.5 ||
        (clip && clip.compareDocumentPosition(toggle.trigger) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (toggle.opening && (toggle.card || !follows)) {
        const under = openedEnd(toggle, rows) - top + toggle.top - toggle.bottom;
        const toEnd = scrollEnd(viewport) - viewport.scrollTop - top + toggle.top;
        const overflow = under + (toEnd - Math.max(0, under) > TO_END_ROOM ? TO_END_ROOM : 0);
        const room = toggle.top - viewport.getBoundingClientRect().top - toggle.head;
        const before = toggle.reveal.now;
        brought = revealed(toggle, Math.max(0, Math.min(overflow, room))) - before;
      }
      const target = viewport.scrollTop + top - toggle.top + toggle.reveal.now;
      if (Math.abs(target - viewport.scrollTop) > 0.25) viewport.scrollTop = target;
      if (lastPress?.trigger === toggle.trigger) {
        lastPress.top = toggle.top - toggle.reveal.now;
        lastPress.revealed = toggle.given + toggle.reveal.now;
      }
      if (follows) {
        movingFoot = pressed;
        carryPanel(null);
        const correction = viewport.scrollTop - target;
        shiftUntilLayout(pressed.cell, correction, box.height);
        const index = rows.indexOf(pressed);
        const next = rows[index + 1];
        if (next) {
          const by = pressed.top + box.height + correction - next.top;
          if (Math.abs(by) > 0.5) {
            for (const row of rows.slice(index + 1)) shiftUntilLayout(row.cell, by);
          }
        }
      }
    }
    const waited = queued;
    queued = readQueue(rows[0]?.cell.parentElement);
    if ([...waited.keys()].some((id) => !queued.has(id))) sentUntil = now + PIN_WAIT_MS;
    // The list makes up for the new message and not for the space its card leaves below.
    if (now < sentUntil && now >= readerUntil && isLive()) {
      const end = scrollEnd(viewport);
      if (viewport.scrollTop > end) viewport.scrollTop = end;
    }
    const nextScroll = viewport.scrollTop;
    if (toggle && nextHeight !== height) watched = WATCHED_FRAMES;
    // The way a press scrolls to what it opened is no part of how the rows move among themselves.
    const scrolled = nextScroll - scroll - brought;
    const seenHeight = height;
    const gone = left;
    left = [];
    frame = nextFrame;
    tops = new Map(rows.map(({ id, top }) => [id, top]));
    height = nextHeight;
    scroll = nextScroll;

    // A queued message can leave as the turn over it ends, or as its steps fold to one line. They
    // fade where they stood, while the flight brings the other rows over them.
    const list = rows[0]?.cell.parentElement;
    const flight =
      viewport.dataset.promptScroll !== undefined &&
      before.size > 0 &&
      motionPreference(viewport) === "full"
        ? rows.findIndex(({ cell }) => cell.querySelector("[data-prompt-landing]"))
        : -1;
    // What comes in over the message meanwhile has nothing else to bring it in.
    const arrived = rows.slice(0, Math.max(0, flight)).filter(({ id }) => !before.has(id));
    for (const { cell } of arrived)
      if (cell.querySelector('[data-timeline-row-kind="turn-fold"]')) foldLabel(cell, true);
      else if (!cell.querySelector(".step-row-enter"))
        cell.animate(FADES_IN, {
          id: GLIDE_ID,
          duration: FADE_IN_MS,
          delay: FADE_WAIT_MS,
          easing: ARRIVE_EASING,
          fill: "backwards",
        });
    const folds = gone.length
      ? arrived.filter(({ cell }) =>
          cell.querySelector(
            ':is([data-timeline-row-kind="turn-fold"], [data-timeline-row-kind="work-toggle"])',
          ),
        )
      : [];
    if (list && folds.length > 0) {
      const lines = folds.map(({ cell }) => cell.getBoundingClientRect().top);
      for (const { row, cell } of gone) {
        const id = row.dataset.timelineRowId;
        const seen = id === undefined ? undefined : seenPlaces.get(viewport)?.get(id);
        if (seen === undefined || tops.has(id!) || id === LIVE_ACTIVITY_ROW_ID) continue;
        // A line whose place the fold takes is all but gone before that shows, or both would smear.
        const replaced =
          row.dataset.timelineRowKind === "working" ||
          lines.some((top) => Math.abs(top - seen) < ROW_SEAM);
        putBack(list, { row, cell }, 0);
        stands.set(cell, seen);
        if (row.dataset.timelineRowKind === "working") {
          foldLabel(cell, false);
          fadeOut(cell, 60, MOVE_EASING);
        } else fadeOut(cell, replaced ? SIGN_OUT_MS : FADE_OUT_MS, FADE_EASING);
      }
      holdLeaving(viewport);
    }

    if (
      viewport.dataset.promptScroll !== undefined ||
      movingFoot ||
      before.size === 0 ||
      resized ||
      now < readerUntil ||
      now < Number(viewport.dataset.carriedUntil ?? 0) ||
      !(toggle ? !toggle.instant : isLive()) ||
      // Replay owns its scroll, but the list can coalesce several panel resizes into a single
      // large step. Keep carrying reflows even while another panel is animating.
      ((!replay || toggled) &&
        !openingAboveWait &&
        viewport.querySelector(
          ':is([data-glide="grow"], [data-glide="shrink"]):not([data-carries] .activity-disclosure-panel)',
        )) ||
      motionPreference(viewport) !== "full"
    ) {
      owed = 0;
      if (grown) carryPanel(null);
      if (toggled) cutToRoom(rows, movingFoot);
      return;
    }
    // Replay already chases its own scroll target. Carry only reflows within the list.
    owed = (now < owedUntil ? owed : 0) + grown;
    if (grown) owedUntil = now + PIN_WAIT_MS;
    // The composer's space scrolls the list too, and moves on its own. The space a queued message
    // leaves takes the list a second scroll to close.
    const sent = now < sentUntil;
    const follow =
      sent || correction
        ? scrolled
        : chasing
          ? Math.min(0, scrolled)
          : Math.sign(scrolled) === Math.sign(owed)
            ? Math.sign(owed) * Math.min(Math.abs(scrolled), Math.abs(owed))
            : 0;
    owed = sent || chasing ? 0 : owed - follow;
    // The list scrolls right after it grew, which nothing here would hear of before the paint.
    if (Math.abs(owed) >= 1 && !rechecking) {
      rechecking = true;
      queueMicrotask(() =>
        queueMicrotask(() => {
          settle();
          rechecking = false;
        }),
      );
    }

    const viewHeight = viewport.clientHeight;
    // Loading history can move the entire run by several screens in list coordinates.
    // Test travel relative to the pressed row, after subtracting that common offset.
    const held = pressed ? (before.get(pressed.id) ?? pressed.top) - pressed.top + follow : 0;
    // A row that lands screens away, or comes from there, moves as far as it can be seen: from its
    // place to the composer. Any further and it is gone before the eye can follow it.
    // What the page still scrolls up is part of that way.
    const coming = toggle ? Math.max(0, toggle.reveal.to - toggle.reveal.now) : 0;
    const furthest = viewHeight + coming;
    let reach = furthest;
    const seenFrom = (top: number) => {
      const composer = viewport
        .closest('[data-t3-surface="canvas"]')
        ?.querySelector('[data-slot="composer-host"]')
        ?.getBoundingClientRect().top;
      const from = rows[0]?.cell.parentElement?.getBoundingClientRect().top;
      if (reach === furthest && composer !== undefined && from !== undefined)
        reach = Math.min(furthest, Math.max(ROW_EDGE, composer - from - top + coming + ROW_EDGE));
      return reach;
    };
    // How far the list moved a row that a press turned around, which is not how far it still has to go.
    const turned = new Map<Placed, number>();
    let takenOver = false;
    const ways = rows.map((row) => {
      // A newly measured predecessor must not inherit a glide through the heading.
      if (pressed && row.top <= pressed.top) return 0;
      const from = before.get(row.id) ?? sentFrom(row, waited);
      if (from === undefined) return undefined;
      const by = from - row.top + follow - held;
      if (Math.abs(by) <= viewHeight) {
        if (!toggle?.turned || Math.abs(by) < 1) return by;
        turned.set(row, by);
      }
      // The answer can land many screens away. Only carry the visible stretch,
      // starting from the old position on open and the viewport edge on close.
      if (!pressed) return undefined;
      // A press can turn a fold around on the way. This is the one move from where the row is
      // drawn now, and what was left of the other way ends here. Going on with it could still
      // open a fold that has just been closed.
      const painted = by + underway(row.cell);
      for (const glide of glides.get(row.cell)?.keys() ?? []) glide.cancel();
      glides.delete(row.cell);
      takenOver = true;
      return Math.min(seenFrom(row.top + Math.min(0, painted)), painted);
    });
    if (tail?.id === LIVE_ACTIVITY_ROW_ID && ways.at(-2) === undefined)
      ways[rows.length - 1] = undefined;
    // The status line moves from over the work to under it when only agents go on. It would cover
    // what stays on its way past, so it comes in where it belongs now.
    const passed = tail ? before.get(tail.id) : undefined;
    const crossed =
      !toggled &&
      passed !== undefined &&
      rows.some((row) => row !== tail && (before.get(row.id) ?? passed) > passed)
        ? rows.length - 1
        : -1;
    if (crossed >= 0) ways[crossed] = undefined;
    if (carryingWait && wait && previousWait) {
      // A reply can take over mid-glide, while the last tool also changes its bottom padding.
      const offset = previousWait.top - wait.top;
      // Hold the copy at the old inset when the next line starts a block.
      if (takesOver && offset) overlay.style.translate = `0 ${offset}px`;
      ways[rows.indexOf(wait)] = (takesOver ? 0 : offset) + follow - held;
      // A step can be replaced while the wait is fading into it. Resume from the last paint.
      if (!overlay && previousOpacity < 1) {
        wait.cell.animate([{ opacity: previousOpacity }, { opacity: 1 }], {
          id: GLIDE_ID,
          duration: ADJUST_MS,
          easing: ARRIVE_EASING,
        });
      }
    }
    // When what stood between folds, a row that was out of sight above shows up where it belongs
    // now. It would only race down past its place while the rows below it come up.
    for (let index = rows.length - 2; index >= 0; index--) {
      const own = ways[index];
      if (
        own === undefined ||
        rows[index + 1]!.top - nextScroll + own + underway(rows[index]!.cell) > -LIST_HEADER_ROOM
      )
        continue;
      if (Math.abs(own - (ways[index + 1] ?? Number.POSITIVE_INFINITY)) >= 1)
        ways[index] = undefined;
    }
    const lastSeen = ways.findLastIndex((own) => own !== undefined);
    // A row that was not there yet travels with the one above it.
    let by = 0;
    let previous: HTMLElement | undefined;
    const lanes = rows.map((row, index) => {
      if (shown.get(row.cell) !== row.id) {
        if (shown.has(row.cell)) {
          for (const animation of row.cell.getAnimations())
            if (animation.id === GLIDE_ID) animation.cancel();
          glides.delete(row.cell);
        }
        shown.set(row.cell, row.id);
      }
      const own = ways[index];
      const source =
        carryingWait && row === wait
          ? previousWait?.cell
          : own === undefined && !before.has(row.id)
            ? previous
            : undefined;
      if (own !== undefined) previous = row.cell;
      if (source && source !== row.cell && !toggled) {
        // An arrival shares earlier glides too, or it clips the line above until they land.
        for (const [glide, { way, laid }] of glides.get(source) ?? []) {
          const effect = glide.effect;
          if (!(effect instanceof KeyframeEffect) || glide.currentTime === null) continue;
          if (!laid) {
            const rest = restOf(way, drawnTime(glide, { way, laid }));
            if (rest.length) slide(row.cell, rest);
            continue;
          }
          const carried = row.cell.animate(effect.getKeyframes(), {
            ...effect.getTiming(),
            id: GLIDE_ID,
            composite: "add",
          });
          if (glide.startTime !== null) carried.startTime = glide.startTime;
          track(row.cell, carried, { way, laid });
        }
      }
      by = own ?? by;
      const end = (rows[index + 1]?.top ?? nextHeight) - nextScroll;
      return {
        row,
        own,
        by,
        start: row.top - nextScroll,
        end,
        covered: 0,
        clear: 0,
        edge: undefined as HTMLElement | undefined,
      };
    });
    // The messages under the rows go with them. Among themselves they move on their own.
    const cards =
      queued.size > 0 &&
      queued.size === waited.size &&
      [...queued.keys()].every((id) => waited.has(id))
        ? [...viewport.querySelectorAll<HTMLElement>("[data-queued-message-id]")]
        : [];
    const [firstCard] = cards;
    const cardsBy = firstCard
      ? Math.min(
          waited.get(firstCard.dataset.queuedMessageId!)! -
            queued.get(firstCard.dataset.queuedMessageId!)! +
            follow -
            held,
          viewHeight,
        )
      : 0;
    const moves = Math.abs(cardsBy) >= 1 || lanes.some((lane) => Math.abs(lane.by) >= 1);
    // A row never paints over the ones below: what they still cover shows as they clear it.
    let floorRest = Math.min(...queued.values()) - nextScroll;
    let floor = floorRest + (firstCard ? cardsBy + underway(firstCard) : 0);
    let edge: HTMLElement | undefined = firstCard;
    // A row can also come in while the ones below it are still on their way. What takes over
    // a wait mid-glide covers the steps above it for the rest of the way.
    if (moves || ways.includes(undefined) || takesOver)
      for (const lane of lanes.toReversed()) {
        const from = lane.by + underway(lane.row.cell);
        // A row the list has yet to measure already pushes the ones below it, and is not here to
        // see. The one above it is no taller for that.
        const height =
          toggled || lane.own === undefined ? 0 : lane.row.cell.getBoundingClientRect().height;
        if (height) lane.end = Math.min(lane.end, lane.start + height);
        lane.covered = lane.end + from - floor;
        lane.clear = Math.min(0, lane.end - floorRest);
        lane.edge = edge;
        if (lane.start + from >= floor) continue;
        floor = lane.start + from;
        floorRest = lane.start;
        edge = lane.row.cell;
      }

    // The list can publish its height and its rows' places in different frames, and room kept at
    // the end can take up all of the growth. Only the pressed row itself tells which way it goes.
    const own = pressed && pressed.cell === pressedCell ? lanes[rows.indexOf(pressed)] : undefined;
    const opened = own
      ? own.end - own.start - Number.parseFloat(own.row.cell.style.getPropertyValue("--row-room"))
      : grown;
    // A large fold can span most of the viewport. Give it the same soft tail as a send.
    const largeFold = grown < 0 && lanes.some(({ by }) => by > viewHeight / 4);
    // The rows below keep to the page while it scrolls to what opened, or they would come up with
    // it first and be pushed out again.
    const revealing = toggle !== undefined && toggle.reveal.to !== 0;
    const group =
      !toggled &&
      lanes.find(
        ({ row }) => !before.has(row.id) && row.cell.querySelector("[data-subagent-group]"),
      );
    const lostHeader = gone.some(({ row }) => row.dataset.timelineRowKind === "working");
    const closingTurn =
      !toggled && gone.length
        ? lanes.findLast(
            ({ row }) =>
              !before.has(row.id) &&
              row.cell.querySelector(
                lostHeader
                  ? '[data-timeline-row-kind="turn-fold"]'
                  : '[data-timeline-row-kind="turn-fold"].step-row-enter',
              ),
          )
        : undefined;
    const takesLine = gone.some(({ row }) => row.dataset.delivery === "shown");
    const handoff = group && gone.some(({ row }) => row.querySelector(".timeline-reply-wait"));
    const timing =
      (group || takesLine) && delivered < 0
        ? { duration: ADJUST_MS, easing: DISCLOSURE_EASING }
        : delivered >= 0
          ? SEND_TIMING
          : revealing
            ? REVEAL_TIMING
            : toggled
              ? { duration: toggle?.opening ? OPEN_MS : CLOSE_MS, easing: DISCLOSURE_EASING }
              : chasing || (largeFold && !closingTurn)
                ? { duration: GLIDE_MS, easing: GLIDE_EASING }
                : { duration: grown < 0 ? ARRIVE_MS : MOVE_MS, easing: MOVE_EASING };
    // What a row can stand in for: those that left, and the status line, which moves on below.
    const vacated = [LIVE_ACTIVITY_ROW_ID, ...gone.map(({ row }) => row.dataset.timelineRowId!)]
      .map((id) => before.get(id))
      .filter((top) => top !== undefined);
    // Over this much of a screen the compositor can be a paint off the clips.
    // Move that edge with layout so it and the uncovered rows paint together.
    const laid = revealing || (toggled && lanes.some(({ by }) => Math.abs(by) > viewHeight / 4));
    // The page needs a moment to lay out this much. Everything that moves waits for it, or the
    // first frame would show the way half gone.
    const waiting: Animation[] = [];
    // The browser may hand a clip to the compositor, a paint ahead of that edge. A cell has no
    // outline to see, but only the page can animate one, so the clip stays with the page too.
    const together = laid ? ["0px", "1px"].map((outlineOffset) => ({ outlineOffset })) : [];
    const reveals: Animation[] = [];
    let lead: Animation | undefined;
    const travel = (cell: HTMLElement, by: number, to: number) => {
      const stretch: Stretch = {
        from: by,
        to,
        began: 0,
        duration: timing.duration,
        eased: timing.easing === MOVE_EASING ? moveAt : glideAt,
      };
      if (!laid) {
        const glide = slide(cell, [stretch]);
        lead ??= glide;
        return;
      }
      const positioned = view.getComputedStyle(cell).position !== "static";
      const glide = cell.animate(
        [by, to].map((y, index) =>
          positioned ? { top: `${y}px` } : { ...together[index], translate: `0px ${y}px` },
        ),
        { ...timing, id: GLIDE_ID, composite: "add" },
      );
      waiting.push(glide);
      track(cell, glide, { way: [stretch], laid });
      lead ??= glide;
    };
    const uncover = (cell: HTMLElement, from: string, to?: string) => {
      uncovers.get(cell)?.cancel();
      const clip = cell.animate(
        [
          { ...together[0], clipPath: from },
          { ...together[1], ...(to === undefined ? {} : { clipPath: to }) },
        ],
        { ...timing, id: GLIDE_ID, fill: "backwards" },
      );
      uncovers.set(cell, clip);
      if (laid) waiting.push(clip);
      return clip;
    };
    /** Where a way ends: at the row's place, or where it leaves the view if that is screens away. */
    const landing = (by: number) => (Math.abs(by) <= viewHeight ? 0 : Math.min(0, by + reach));
    // The list goes on measuring what opened. A row on its way out of view keeps that way, or it
    // would come to rest short of the edge and vanish from there.
    const leavesView = (cell: HTMLElement) =>
      [...(glides.get(cell)?.values() ?? [])].some(({ way }) => way.some(({ to }) => to <= -1));
    lanes.forEach(({ row, own, by, start, end, covered, clear, edge }, index) => {
      // The replay can reach the next screen before the glide ends. Its rows must already
      // be travelling together or the incoming rows cover the ones still on screen.
      // A previous glide can still hold the cell on screen after its layout box has left. What the
      // page has yet to scroll up shows on the way.
      const from = by + underway(row.cell);
      const inView =
        (chasing || Math.min(start, start + from) < furthest) &&
        Math.max(end, end + from) > -LIST_HEADER_ROOM;
      if (!inView) return;
      // A newly delivered queue item divides two turns. A recycled status cell
      // must not travel through the message from the previous turn.
      if (delivered >= 0 && index > delivered) {
        for (const animation of row.cell.getAnimations())
          if (animation.id === GLIDE_ID) animation.cancel();
        glides.delete(row.cell);
        row.cell.animate(
          [
            { opacity: 0, transform: "translateY(4px)" },
            { opacity: 1, transform: "none" },
          ],
          {
            id: GLIDE_ID,
            delay: SEND_TIMING.duration + 30,
            duration: ADJUST_MS,
            easing: DISCLOSURE_EASING,
            fill: "backwards",
          },
        );
        return;
      }
      if (row.cell === pressedCell) {
        if (Math.abs(opened) >= 1) {
          const from = view.getComputedStyle(row.cell).clipPath;
          row.cell.style.setProperty("--row-room", `${end - start}px`);
          const clip = uncover(row.cell, from);
          // A long fold moves the rows below it with layout, which starts at once.
          if (opened > 0 || largeFold) reveals.push(clip);
        }
      } else if (
        index !== delivered &&
        covered >= 1 &&
        (moves || own === undefined || takesOver) &&
        !(takesLine && row.cell.querySelector('[data-timeline-row-kind="working"]'))
      ) {
        // For a long answer only the visible stretch travels, and a fold that turned around
        // still has the other way in its edge. The actual edge tells each step when to show,
        // even if measurement changes that gap.
        if (edge && (!toggled || covered - clear > viewHeight || underway(edge) !== 0)) {
          // An earlier clip of its own would go on over this one.
          uncovers.get(row.cell)?.cancel();
          const opening = openings.get(row.cell);
          if (group && row === group.row) {
            const bottom = row.cell.getBoundingClientRect().bottom;
            const lines = Array.from(
              row.cell.querySelectorAll<HTMLElement>(".minimal-agents-header, .minimal-agent-row"),
              (line) => ({
                line,
                room: Math.max(0, bottom - line.getBoundingClientRect().bottom - ROW_SEAM * 2),
              }),
            );
            for (const { line } of lines) line.style.opacity = "0";
            openings.set(row.cell, { edge, gap: -clear, lines });
          } else openings.set(row.cell, { ...opening, edge, gap: -clear });
          row.cell.style.clipPath = coveredBy(covered);
        } else reveals.push(uncover(row.cell, coveredBy(covered), coveredBy(clear)));
      } else if (moves && !toggled && openings.has(row.cell)) {
        revealLines(openings.get(row.cell)?.lines, 0);
        openings.delete(row.cell);
        row.cell.style.clipPath = "";
      }
      // What opens comes into focus as the rows below uncover it.
      if (toggle?.opening && !before.has(row.id) && pressed && row.top > pressed.top) {
        const fade = row.cell.animate([{ opacity: 0 }, {}], {
          id: GLIDE_ID,
          duration: ARRIVE_MS,
          easing: ARRIVE_EASING,
          fill: "backwards",
        });
        if (laid) waiting.push(fade);
      }
      const replaces = vacated.some((top) => top === row.top || top === row.top - scrolled);
      if (
        own === undefined &&
        !replaces &&
        row !== closingTurn?.row &&
        !toggled &&
        (index < lastSeen || index === crossed) &&
        !row.cell.querySelector(".step-row-enter, .chat-markdown[data-streaming]")
      ) {
        row.cell.animate([{ opacity: 0 }, {}], {
          id: GLIDE_ID,
          duration: ARRIVE_MS,
          easing: ARRIVE_EASING,
          fill: "backwards",
        });
      }
      if (handoff && row.id === LIVE_ACTIVITY_ROW_ID) {
        // The launch step was still showing this same wait. Hand it straight to the
        // new row at the foot of the card, instead of replaying its mount delay.
        const wait = row.cell.querySelector<HTMLElement>('[data-timeline-row-kind="thinking"]');
        if (wait) {
          wait.style.animation = "none";
          delete wait.dataset.waitEntering;
          wait.animate(
            [{ opacity: 1 }, { opacity: 0, offset: SIGN_OUT_MS / FADE_IN_MS }, { opacity: 1 }],
            { duration: FADE_IN_MS, easing: "linear" },
          );
        }
      }
      // The line goes before the one that takes its place shows, and what follows waits until that
      // one has cleared its own.
      if (takesLine && own === undefined)
        row.cell.animate([{ opacity: 0 }, {}], {
          id: GLIDE_ID,
          duration: FADE_IN_MS,
          delay:
            index === lanes.findIndex((lane) => lane.own === undefined) ? SIGN_OUT_MS : MOVE_MS / 2,
          easing: ARRIVE_EASING,
          fill: "backwards",
        });
      if (Math.abs(by) < 1) return;
      travel(row.cell, by, toggled && leavesView(row.cell) ? by : landing(by));
    });
    if (Math.abs(cardsBy) >= 1) for (const card of cards) travel(card, cardsBy, landing(cardsBy));

    if (openings.size && openingFrame === undefined)
      openingFrame = view.requestAnimationFrame(revealOpenings);
    if (takenOver) for (const animation of stopped.splice(0)) animation.cancel();

    // What folds stays where it was while the rows below close over it. Steps that fold on their
    // own let go of the eye as well, before the reply takes their place.
    if (!list) return;
    // Those still leaving keep their place when the list scrolls again.
    const shift = chasing ? follow : scrolled - held;
    if (Math.abs(shift) >= 1)
      for (const cell of list.querySelectorAll<HTMLElement>("[data-leaving]"))
        cell.style.top = `${Number.parseFloat(cell.style.top) + shift}px`;
    const inset = gone.length
      ? list.getBoundingClientRect().top - viewport.getBoundingClientRect().top + nextScroll
      : 0;
    if (closingTurn) foldLabel(closingTurn.row.cell, true);
    const seen = [...before.values()].toSorted((first, second) => first - second);
    for (const { row, cell } of gone) {
      const id = row.dataset.timelineRowId;
      const top = id === undefined ? undefined : before.get(id);
      if (top === undefined || tops.has(id!)) continue;
      // A step that takes over the status line draws it out itself.
      if (id === LIVE_ACTIVITY_ROW_ID && overlay) continue;
      const place = top + shift;
      const start = place - nextScroll;
      const end = (seen.find((other) => other > top) ?? seenHeight) + start - top;
      // The list can put a row where it goes first, and drop it while it is still on its way.
      const riding = toggle?.opening ? underway(cell) : 0;
      if (end + riding + inset <= 0 || start + riding + inset > viewHeight) continue;
      const inWay = lanes.find(
        (lane) =>
          lane.own === undefined &&
          lane.start + lane.by < end - ROW_SEAM &&
          lane.end + lane.by > start + ROW_SEAM &&
          // Nothing of it shows before it has waited.
          !lane.row.cell.querySelector("[data-timeline-row-id][data-waits]"),
      );
      // The line that said where a message was turns into the one that says its turn is under way.
      if (inWay && row.dataset.delivery === "shown") {
        row.style.animation = "none";
        putBack(list, { row, cell }, place - inWay.by);
        if (Math.abs(inWay.by) >= 1) travel(cell, inWay.by, 0);
        fadeOut(cell, SIGN_OUT_MS, FADE_EASING);
        continue;
      }
      if (row.dataset.delivery === "") continue;
      if (id === LIVE_ACTIVITY_ROW_ID) {
        // Reattaching drops the arrival animation, including its backwards fill.
        const began = row.dataset.waitEntering;
        if (began === "") continue;
        if (began) row.style.opacity = String(Math.min(1, (now - Number(began)) / 100));
        putBack(list, { row, cell }, place);
        fadeOut(cell, SIGN_OUT_MS, FADE_EASING);
        continue;
      }
      const moved = (lane: (typeof lanes)[number]) => turned.get(lane.row) ?? lane.by;
      // The first row below can come up from the composer's edge, over the foot of the last step.
      const below = lanes.find(
        (lane) =>
          lane.own !== undefined &&
          lane.start + moved(lane) >= (toggled ? start + ROW_SEAM : end - 1),
      );
      const closes = below !== undefined && moved(below) >= 1;
      // The list drops the rows an opening pushes out of view. They leave with the ones it keeps.
      const pushed =
        toggle?.opening && top > (before.get(toggle.row) ?? Infinity)
          ? lanes.find((lane) => lane.own !== undefined && lane.by <= -1)
          : undefined;
      // A finish can bring the prompt and summary back over the last visible steps.
      if (!pushed && !riding && ((inWay && !closingTurn) || (toggled && !closes))) continue;
      putBack(list, { row, cell }, place);
      if (riding) {
        for (const ride of glides.get(cell)!.keys())
          ride.addEventListener("finish", () => cell.remove());
        continue;
      }
      if (pushed) {
        const way = landing(pushed.by) - pushed.by;
        const exit = cell.animate(
          laid
            ? [{ top: "0px" }, { top: `${way}px` }]
            : [{ translate: "0px 0px" }, { translate: `0px ${way}px` }],
          { ...timing, id: GLIDE_ID, composite: laid ? "add" : "replace", fill: "both" },
        );
        if (laid) waiting.push(exit);
        exit.onfinish = exit.oncancel = () => cell.remove();
        continue;
      }
      if (closes) {
        const exit = uncover(
          cell,
          coveredBy(end - below.start - underway(below.row.cell)),
          coveredBy(end - below.start),
        );
        if (toggled) {
          const fade = cell.animate([{}, { opacity: 0 }], { ...timing, id: GLIDE_ID });
          if (laid) waiting.push(fade);
          if (lead && !laid) for (const move of [exit, fade]) shareClock(move, lead);
          exit.onfinish = exit.oncancel = () => cell.remove();
          continue;
        }
      }
      if (!closingTurn) {
        fadeOut(cell, ADJUST_MS, ARRIVE_EASING);
        continue;
      }
      if (row.dataset.timelineRowKind === "working") {
        foldLabel(cell, false);
        fadeOut(cell, 60, MOVE_EASING);
        continue;
      }
      // Leave each step in place until the heading (or a retained card) reaches it.
      // Invert that glide once, rather than measuring a moving edge every frame.
      const above = lanes.findLast((lane) => lane.start + lane.by <= start + ROW_SEAM);
      if (!above || above.by >= 0) {
        fadeOut(cell, SIGN_OUT_MS, FADE_EASING);
        continue;
      }
      const room = start - (above.end + above.by);
      const until = Math.min(1, (room + ROW_SEAM) / -above.by);
      const at = timing.easing === MOVE_EASING ? moveAt : glideAt;
      let low = 0,
        high = 1;
      for (let i = 0; i < 8; i++) {
        const mid = (low + high) / 2;
        if (at(mid) < until) low = mid;
        else high = mid;
      }
      const finish = high * timing.duration;
      const fade = cell.animate(FADES_OUT, {
        duration: Math.min(SIGN_OUT_MS, finish),
        delay: Math.max(0, finish - SIGN_OUT_MS),
        fill: "forwards",
      });
      if (lead) shareClock(fade, lead);
      fade.onfinish = fade.oncancel = () => cell.remove();
    }

    // The compositor starts a glide a frame or more after the page starts a clip, and a row would
    // show through the one that is still leaving it. A frame late it only shows a little later.
    // What closes is best a frame early instead.
    const glide = lead;
    if (laid) {
      for (const { clock } of toggle?.reveal.parts ?? [])
        if (clock.playState === "paused") waiting.push(clock);
      for (const move of waiting) move.pause();
      starting = view.requestAnimationFrame(() => {
        starting = undefined;
        startPaused(waiting);
      });
      return;
    }
    if (!glide || !reveals.length) return;
    if (toggled) {
      for (const clip of reveals) shareClock(clip, glide);
      return;
    }
    for (const clip of reveals) clip.pause();
    const start = () => {
      for (const clip of reveals)
        if (clip.playState === "paused") clip.startTime = Number(glide.startTime ?? now) + FRAME_MS;
    };
    glide.ready.then(start, start);
  };

  // The list measures and scrolls in animation frames and resize callbacks. An observed box that
  // changes size reports back after the frames ran and before that frame is painted. A change made
  // by another resize callback only reaches boxes deeper in the page than that callback's own.
  const probeRoot = doc.createElement("div");
  probeRoot.ariaHidden = "true";
  probeRoot.style.cssText =
    "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;contain:strict";
  let probe = probeRoot;
  for (let depth = 0; depth < PROBE_DEPTH; depth++)
    probe = probe.appendChild(doc.createElement("div"));
  probe.style.width = "1px";
  let asked = false;
  const watch = () => {
    if (asked) return;
    asked = true;
    probe.style.width = probe.style.width === "1px" ? "2px" : "1px";
  };
  // oxlint-disable-next-line t3code/no-raw-resize-observer -- Native per-frame delivery places the rows before paint.
  const frames = new ResizeObserver(() => {
    asked = false;
    afterLayout = "ready";
    view.setTimeout(() => {
      if (afterLayout === "deferred" && probeRoot.isConnected) watch();
      afterLayout = "idle";
    });
    settle();
    const revealing =
      toggle &&
      toggle.reveal.now !== toggle.reveal.to &&
      toggle.reveal.parts.some(({ clock }) => clock.playState !== "finished");
    // Nothing moved along with this part, so it goes by itself.
    if (revealing && starting === undefined)
      startPaused(toggle!.reveal.parts.map(({ clock }) => clock));
    if (watched-- > 0 || revealing) {
      view.requestAnimationFrame(watch);
      return;
    }
    goOn();
    if (toggle && toggle.trigger.getAttribute("aria-busy") !== "true") {
      const moving = viewport
        .getAnimations({ subtree: true })
        .some(
          (animation) =>
            animation.id === GLIDE_ID ||
            (animation.effect instanceof KeyframeEffect &&
              animation.effect.target?.matches('[data-glide="grow"], [data-glide="shrink"]')),
        );
      if (moving) view.requestAnimationFrame(watch);
      else releasePress();
    }
  });
  // Hears what the list writes in resize callbacks that run after the probe's.
  const changes = new MutationObserver((records) => {
    startOver();
    if (
      records.some(
        ({ target, attributeName }) =>
          attributeName === "data-awaits-output" && target === lastPress?.trigger,
      )
    )
      pressOn();
    if (!toggle && !isLive()) {
      tops.clear();
      return;
    }
    for (const { target, removedNodes } of records)
      for (const cell of removedNodes) {
        if (!(cell instanceof HTMLElement)) continue;
        const row = cell.querySelector<HTMLElement>("[data-timeline-row-id]");
        if (row) left.push({ row, cell });
        // Some disclosures unmount their detail immediately. The row's clip
        // still needs that text until the next row has closed over it.
        if (
          pressedCell &&
          target instanceof HTMLElement &&
          target.id &&
          target.id === toggle?.trigger.getAttribute("aria-controls") &&
          toggle.trigger.getAttribute("aria-expanded") === "false" &&
          !target.hasChildNodes() &&
          !cell.hasAttribute("data-leaving")
        ) {
          const layer = target.appendChild(doc.createElement("div"));
          layer.dataset.leaving = "";
          layer.inert = true;
          layer.style.height = "0";
          layer.append(cell);
          cell.scrollTop = innerScroll.get(cell) ?? 0;
        }
      }
    // Our own clips also write styles. Only list measurements, new children
    // and a history response extend a press while the list settles.
    if (!toggle || records.some((record) => record.attributeName !== "style"))
      watched = WATCHED_FRAMES;
    // Allow one correction for a later list measurement. A correction can itself
    // write clips and spacing; recursively settling those mutations can starve
    // paint and input indefinitely. Coalesce further writes into the next frame.
    if (afterLayout === "idle") watch();
    else if (afterLayout === "ready") {
      afterLayout = "corrected";
      settle();
    } else afterLayout = "deferred";
  });

  const letGo = () => {
    releasePress();
    lastPress = undefined;
  };
  const readerScrolls = (ms = READER_SCROLL_MS) => {
    replayOffsets.delete(viewport);
    letGo();
    readerUntil = view.performance.now() + ms;
  };
  const listeners = new AbortController();
  const on = <Type extends keyof HTMLElementEventMap>(
    type: Type,
    listener: (event: HTMLElementEventMap[Type]) => void,
  ) =>
    viewport.addEventListener(type, listener, {
      capture: true,
      passive: true,
      signal: listeners.signal,
    });
  on("animationstart", (event) => {
    if (event.animationName === "stream-word-in" && event.target instanceof Element)
      wordStarts.set(event.target, view.performance.now() - event.elapsedTime * 1000);
  });
  on("wheel", () => readerScrolls());
  on("touchmove", () => readerScrolls());
  on("keydown", (event) => {
    if (scrollsPage(event, viewport)) readerScrolls();
    // A native button answers a key with a click.
    if ((event.key === "Enter" || event.key === " ") && event.target instanceof Element)
      if (event.target.matches('[role="button"][aria-expanded]:not(button)')) press(event.target);
  });
  on("pointerdown", (event) => {
    if (event.target !== viewport) return;
    // The scrollbar, until it is let go.
    readerScrolls(Number.POSITIVE_INFINITY);
    view.addEventListener("pointerup", () => readerScrolls(), {
      once: true,
      signal: listeners.signal,
    });
  });
  on("scroll", ({ target }) => {
    if (target !== viewport && target instanceof Element) innerScroll.set(target, target.scrollTop);
    else if (target === viewport) {
      const reading = view.performance.now() < readerUntil || !isLive();
      if (reading && !toggle) trim();
      // A fold that closes can clamp the page for a moment. The press puts it back itself.
      if ((reading && !toggle) || (!slack && (replay ? viewport.scrollTop > scroll : watched <= 0)))
        scroll = viewport.scrollTop;
    }
  });
  // A picture has no height until it is there.
  on("load", ({ target }) => {
    const panel = lastPress?.trigger.getAttribute("aria-controls");
    if (panel && target instanceof Element && doc.getElementById(panel)?.contains(target))
      pressOn();
  });
  const press = (trigger: Element, at?: Point, late = false) => {
    const row = trigger.closest<HTMLElement>("[data-timeline-row-id]");
    if (!row || trigger.hasAttribute("aria-haspopup")) return;
    clearOpenings();
    if (tops.size === 0) settle();
    for (const cell of viewport.querySelectorAll("[data-leaving]")) cell.remove();
    // What a press before set in motion lands once motion is reduced.
    const still = motionPreference(viewport) !== "full";
    if (still)
      for (const animation of viewport.getAnimations({ subtree: true }))
        if (animation.id === GLIDE_ID) animation.cancel();
    readerUntil = 0;
    const cell = row.closest(".messages-timeline-row-frame")?.parentElement;
    if (!cell) return;
    const measured = trigger.getBoundingClientRect().top;
    const known = lastPress?.trigger === trigger ? lastPress : undefined;
    const top = known && Math.abs(known.top - measured) <= 0.5 ? known.top : measured;
    const given = known?.revealed ?? 0;
    lastPress = { trigger, top, revealed: given, at };
    const card = trigger.closest("[data-draws-foot]");
    const canvas = viewport.closest('[data-t3-surface="canvas"]');
    const covers = [
      canvas?.querySelector('[data-slot="composer-shell"]'),
      canvas?.querySelector("[data-composer-status-bumps]"),
    ].flatMap((node) => {
      const box = node?.getBoundingClientRect();
      return box?.height ? [box.top] : [];
    });
    const opening = late || trigger.getAttribute("aria-expanded") === "false";
    const panel = doc.getElementById(trigger.getAttribute("aria-controls") ?? "") ?? trigger;
    // Anything in the row under the panel would jump, so there the panel keeps its own clock.
    const last =
      cell.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom < ROW_PADDING;
    const ids = [...tops.keys()];
    const id = row.dataset.timelineRowId!;
    for (const { clock } of toggle?.reveal.parts ?? []) clock.cancel();
    const turned = toggle?.trigger === trigger;
    if (turned) stopRows();
    else goOn();
    toggle = {
      instant: still,
      row: id,
      trigger,
      opening,
      turned,
      card: opening ? card : null,
      last,
      below: ids[ids.indexOf(id) + 1],
      bottom: Math.min(viewport.getBoundingClientRect().bottom, ...covers),
      top,
      offset: measured - cell.getBoundingClientRect().top,
      given,
      head: card ? 0 : ROW_PADDING,
      reveal: { to: 0, now: 0, parts: [] },
    };
    viewport.dataset.foldAnchored = "";
    if (!late) onPress?.(toggle.row, opening);
    watched = WATCHED_FRAMES;
    watch();
    // A card draws its foot, which has to move with what it holds.
    const next = late ? (tops.get(toggle.below ?? "") ?? height) : undefined;
    carryPanel(
      last && !card && !still ? cell : null,
      next === undefined ? undefined : next - (tops.get(id) ?? next),
    );
  };
  // What a press opened can get its content much later. That still belongs to the press while the
  // reader has left the page where it was.
  const pressOn = () => {
    if (toggle || !lastPress?.trigger.isConnected) return;
    const { trigger, top, at } = lastPress;
    if (trigger.getAttribute("aria-expanded") !== "true") return;
    if (Math.abs(trigger.getBoundingClientRect().top - top) <= 1) press(trigger, at, true);
  };
  // What opens near the edge moves up from under the pointer. A second press in the same place
  // is still meant for it, and not for the row that happened to stop there.
  const pressAgain = (event: MouseEvent) => {
    const { detail, clientX, clientY } = event;
    if (
      !detail ||
      !lastPress?.at ||
      !isSamePlace(event, lastPress.at) ||
      Math.abs(lastPress.revealed) < 1 ||
      !lastPress.trigger.isConnected ||
      (event.target instanceof Node && lastPress.trigger.contains(event.target))
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== "click") return;
    lastPress.trigger.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, view, detail, clientX, clientY }),
    );
  };
  for (const type of ["mousedown", "click"] as const)
    viewport.addEventListener(type, pressAgain, { capture: true, signal: listeners.signal });
  // A pointer that went away and came back means what it now points at.
  const leave = (event: MouseEvent) => {
    if (lastPress?.at && (event.type === "mouseleave" || !isSamePlace(event, lastPress.at)))
      lastPress.at = undefined;
  };
  doc.addEventListener("pointermove", leave, { passive: true, signal: listeners.signal });
  doc.documentElement.addEventListener("mouseleave", leave, { signal: listeners.signal });
  // Text that moves while the reader selects it changes what is selected.
  const select = () => {
    const selection = lastPress && doc.getSelection();
    if (selection && !selection.isCollapsed && viewport.contains(selection.focusNode)) letGo();
  };
  doc.addEventListener("selectionchange", select, { signal: listeners.signal });
  on("click", (event) => {
    const trigger = event.target instanceof Element && event.target.closest("[aria-expanded]");
    if (trigger) press(trigger, event.detail ? { x: event.clientX, y: event.clientY } : undefined);
    else if (lastPress) lastPress.at = undefined;
  });

  doc.body.append(probeRoot);
  frames.observe(probe);
  changes.observe(viewport, {
    attributes: true,
    attributeFilter: ["style", "aria-busy", "data-awaits-output"],
    childList: true,
    subtree: true,
  });
  return () => {
    listeners.abort();
    clearOpenings();
    replayOffsets.delete(viewport);
    releasePress();
    changes.disconnect();
    reserve(0);
    frames.disconnect();
    probeRoot.remove();
  };
}
