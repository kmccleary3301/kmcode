import { FOLLOW_PROMPT } from "./rowGlide";
import { useStableCallback } from "../../hooks/useStableCallback";
import { type DockTiming, glideTimeline, type TimelineGlide } from "./dockMotion";
import { type MessageId, type RunId } from "@t3tools/contracts";
import { CHAT_LIST_ANCHOR_OFFSET } from "@t3tools/shared/chatList";
import { Debouncer } from "@tanstack/react-pacer";
import {
  type SetStateAction,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type LegendListRef } from "@legendapp/list/react";
import {
  CHAT_TIMELINE_ANCHOR_OFFSET,
  timelineContentOverflowsViewport,
  readTimelinePosition,
  observeTimelineRun,
  type TimelineRunObservation,
} from "./timelineScrollAnchoring";
import { GLIDE_MS, GLIDE_PEAK, glideAt, motionPreference } from "~/lib/motion";
import {
  createPageScrollController,
  type PageScrollKey,
  type TimelineScrollKey,
} from "./pageScrollController";
import {
  FOLLOWING,
  initialTimelineFollow,
  navigationReleasesFollow,
  transitionTimelineFollow,
  type TimelineFollow,
  type TimelineFollowEvent,
  type TimelineNavigation,
  type TimelineViewport,
} from "./timelineViewport";
import { resolveTimelineIsAtEnd, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import { measuredEndOffset, settleListScroll } from "./useTimelinePositionRestore";
import {
  releaseChatTimelineAnchor,
  shouldReleaseTimelineAnchorForToolActivity,
} from "../ChatView.logic";
import type { Dispatch, RefObject } from "react";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { deriveThreadActivityRun } from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentThreadStatus } from "@t3tools/client-runtime/state/threads";
import type { TimelineEntry } from "../../session-logic";

interface TimelineAnchor {
  readonly threadKey: string | null;
  readonly messageId: MessageId | null;
}

/** One visit to a thread; a switch starts a new one from the remembered position. */
interface TimelineFollowVisit {
  readonly threadKey: string | null;
  readonly followEnd: boolean;
}

/**
 * Scroll bookkeeping that belongs to one visit. Handlers fetch it for the
 * current visit, so a thread switch leaves the old one behind instead of
 * resetting it.
 */
function createVisitScrollState(
  visit: TimelineFollowVisit,
  showScrollToBottom: (visit: TimelineFollowVisit) => void,
) {
  return {
    visit,
    // Debounce *showing* the scroll-to-bottom pill so it doesn't flash during
    // thread switches. LegendList fires scroll events with isAtEnd=false while
    // initialScrollAtEnd is settling; hiding is always immediate.
    showScrollDebouncer: new Debouncer(() => showScrollToBottom(visit), { wait: 150 }),
    positionedAnchor: null as MessageId | null,
    settledAnchor: null as MessageId | null,
    releaseAnchorScrollHold: null as (() => void) | null,
    pendingAnchorScrollRestore: null as {
      readonly messageId: MessageId;
      readonly offset: number;
    } | null,
    anchorScrollRestoreFrame: null as number | null,
  };
}
type VisitScrollState = ReturnType<typeof createVisitScrollState>;

function stopAnchorPositioning(scroll: VisitScrollState) {
  scroll.positionedAnchor = null;
  scroll.settledAnchor = null;
  scroll.releaseAnchorScrollHold?.();
  scroll.releaseAnchorScrollHold = null;
}

/** Whether the list still shows the anchored message; a thread switch replaces its data. */
function listShowsMessage(list: LegendListRef | null, messageId: MessageId): boolean {
  const rows = list?.getState().data as ReadonlyArray<MessagesTimelineRow> | undefined;
  return rows?.some((row) => row.kind === "message" && row.message.id === messageId) === true;
}

/**
 * The follow mode, read by scroll listeners at event time and by render
 * through useSyncExternalStore. State recorded for an earlier visit is
 * discarded, so a thread switch needs no reset step.
 */
function createTimelineFollowStore() {
  let snapshot: { readonly visit: TimelineFollowVisit | null; readonly follow: TimelineFollow } = {
    visit: null,
    follow: FOLLOWING,
  };
  const listeners = new Set<() => void>();
  // Page keys read the overlay at keypress time; it changes no rendered state.
  let composerOverlay: HTMLElement | null = null;
  const read = (visit: TimelineFollowVisit) =>
    snapshot.visit === visit ? snapshot.follow : initialTimelineFollow(visit.followEnd);
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    /** Ref callback for the composer overlay. */
    attachComposerOverlay: (element: HTMLElement | null) => {
      composerOverlay = element;
    },
    readComposerOverlayHeight: () => composerOverlay?.getBoundingClientRect().height ?? 0,
    dispatch: (visit: TimelineFollowVisit, event: TimelineFollowEvent) => {
      const before = read(visit);
      const after = transitionTimelineFollow(before, event);
      if (snapshot.visit !== visit || after !== snapshot.follow) {
        snapshot = { visit, follow: after };
        for (const listener of listeners) listener();
      }
      return { before, after };
    },
  };
}

function sameRunObservation(
  next: TimelineRunObservation,
  previous: TimelineRunObservation | null,
): boolean {
  return (
    previous !== null &&
    next.threadKey === previous.threadKey &&
    next.hydrated === previous.hydrated &&
    next.runId === previous.runId
  );
}

interface TimelineFollowInput {
  readonly legendListRef: RefObject<LegendListRef | null>;
  readonly loadOldestHistory?: ((signal: AbortSignal) => Promise<unknown> | undefined) | undefined;
  readonly composerTimelineInset: number;
  readonly routeThreadKey: string;
  readonly activeThreadKey: string | null;
  readonly isServerThread: boolean;
  readonly serverProjection: ThreadStructure | null;
  readonly threadStatus: EnvironmentThreadStatus;
  readonly activeActivityRun: ReturnType<typeof deriveThreadActivityRun>;
  readonly activeRunningTurnId: RunId | null;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly timelineAnchorMessageId: MessageId | null;
  readonly setTimelineAnchor: Dispatch<SetStateAction<TimelineAnchor>>;
}

/** The furthest a jump travels, in screens. What lies further off is skipped at full speed. */
const FURTHEST_JUMP = 2;

/** Rides the house spring to the top or the end, which can still move while it is on its way. */
function glideScroll(
  node: HTMLElement,
  target: (node: HTMLElement) => number,
  scrollTo: (offset: number) => void,
  signal: AbortSignal,
) {
  const view = node.ownerDocument.defaultView ?? window;
  const start = node.scrollTop;
  const by = target(node) - start;
  const furthest = FURTHEST_JUMP * node.clientHeight;
  const skips = Math.abs(by) > furthest;
  if (motionPreference(node) !== "full") {
    scrollTo(target(node));
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const from = view.performance.now();
    const step = (now: number) => {
      if (signal.aborted) return resolve();
      const part = (now - from) / GLIDE_MS;
      const gone = glideAt(part);
      const end = target(node);
      const way = skips ? Math.sign(by) * furthest : end - start;
      scrollTo(gone < GLIDE_PEAK ? start + way * gone : end - way * (1 - gone));
      if (part < 1) view.requestAnimationFrame(step);
      else resolve();
    };
    view.requestAnimationFrame(step);
  });
}

async function scrollToTimelineBoundary(
  viewport: TimelineViewport,
  list: LegendListRef,
  key: "Home" | "End",
  signal: AbortSignal,
  loadOldestHistory: TimelineFollowInput["loadOldestHistory"],
) {
  if (key === "Home" && loadOldestHistory) await loadOldestHistory(signal);
  // Let the list lay out prepended history or remove the anchored end space.
  const view = viewport.scrollNode.ownerDocument.defaultView ?? window;
  await new Promise<void>((resolve) => view.requestAnimationFrame(() => resolve()));
  if (signal.aborted) return;

  const releaseHold = viewport.holdProgrammaticScroll();
  if (key === "End") viewport.scrollNode.dataset.scrollingToEnd = "";
  const cancelListScroll = () => {
    delete viewport.scrollNode.dataset.scrollingToEnd;
    list.cancelScroll();
  };
  signal.addEventListener("abort", cancelListScroll, { once: true });
  const target = key === "Home" ? () => 0 : measuredEndOffset;
  try {
    // A frame can cross the entire render buffer. Let the list mount its rows before paint.
    if (viewport.scrollNode.scrollTop !== target(viewport.scrollNode))
      await glideScroll(
        viewport.scrollNode,
        target,
        (offset) => void list.scrollToOffset({ offset, animated: false }),
        signal,
      );
    if (!signal.aborted) await settleListScroll(list, target, () => signal.aborted);
  } finally {
    signal.removeEventListener("abort", cancelListScroll);
    if (!signal.aborted) delete viewport.scrollNode.dataset.scrollingToEnd;
    releaseHold();
  }
}

/** A frame hears of its scrolling before it paints, so what is on screen is the one before. */
interface PaintedScrollTops {
  readonly frame: CSSNumberish | null;
  readonly now: number;
  readonly before: number;
}

/**
 * Keeps the timeline following the live end, anchoring a newly sent turn near
 * the top, and letting the user scroll away. Follow lives in a store the
 * viewport's navigation signal writes, so a scroll gesture does not re-render
 * ChatView unless the follow mode flips.
 */
export function useTimelineFollow(input: TimelineFollowInput) {
  const {
    legendListRef,
    loadOldestHistory,
    composerTimelineInset,
    routeThreadKey,
    activeThreadKey,
    isServerThread,
    serverProjection,
    threadStatus,
    activeActivityRun,
    activeRunningTurnId,
    timelineEntries,
    timelineAnchorMessageId,
    setTimelineAnchor,
  } = input;
  const [visitState, setVisit] = useState<TimelineFollowVisit>(() => ({
    threadKey: activeThreadKey,
    followEnd: readTimelinePosition(routeThreadKey)?.atEnd !== false,
  }));
  let visit = visitState;
  if (visit.threadKey !== activeThreadKey) {
    visit = {
      threadKey: activeThreadKey,
      followEnd: readTimelinePosition(routeThreadKey)?.atEnd !== false,
    };
    setVisit(visit);
  }
  // Keyed by visit, so a pill decision from the previous thread (a pending
  // debounce) never shows here.
  const [pill, setPill] = useState<{ readonly visit: TimelineFollowVisit; readonly show: boolean }>(
    () => ({ visit, show: !visit.followEnd }),
  );
  const showScrollToBottom = pill.visit === visit ? pill.show : !visit.followEnd;
  // Called on every streamed chunk while following; an unchanged pill must
  // bail out instead of re-rendering ChatView.
  const setShowScrollToBottom = (show: boolean) =>
    setPill((current) =>
      current.visit === visit && current.show === show ? current : { visit, show },
    );
  const [followStore] = useState(createTimelineFollowStore);
  // Only the mode is rendered; the whole state would re-render ChatView on every atEnd flip while scrolling.
  const timelineLiveFollowEnabled = useSyncExternalStore(
    followStore.subscribe,
    () => followStore.read(visit).mode === "following",
  );
  const readFollow = () => followStore.read(visit);
  // Async settles outlive their render; this reads the visit shown now.
  const readCurrentFollow = useStableCallback(readFollow);
  const readCurrentVisit = useStableCallback(() => visit);
  const isTimelineAtLogicalEnd = () => {
    const current = readFollow();
    return (
      resolveTimelineIsAtEnd(legendListRef.current?.getState()) ??
      (current.mode === "following" || current.atEnd)
    );
  };
  const visitScrollRef = useRef<VisitScrollState | null>(null);
  /** Only from handlers: the bookkeeping of the visit they run in. */
  const visitScroll = () => {
    if (visitScrollRef.current?.visit !== visit) {
      visitScrollRef.current = createVisitScrollState(visit, (shownVisit) => {
        // A debounce that outlived its visit must not overwrite the current one's pill.
        if (visitScrollRef.current?.visit === shownVisit)
          setPill({ visit: shownVisit, show: true });
      });
    }
    return visitScrollRef.current;
  };
  // The anchor whose list position LegendList reported ready; until then a
  // newly started run must not re-anchor.
  const [laidOutAnchor, setLaidOutAnchor] = useState<MessageId | null>(null);
  const anchorPending =
    timelineAnchorMessageId !== null && laidOutAnchor !== timelineAnchorMessageId;
  const viewportRef = useRef<TimelineViewport | null>(null);
  const [explicitSend, setExplicitSend] = useState<string | null>(null);
  const releaseFollowForNavigation = () => {
    const { before } = followStore.dispatch(visit, { type: "navigated" });
    if (before.mode === "following") viewportRef.current?.followReleased();
    const scroll = visitScroll();
    stopAnchorPositioning(scroll);
    scroll.pendingAnchorScrollRestore = null;
    if (scroll.anchorScrollRestoreFrame !== null) {
      cancelAnimationFrame(scroll.anchorScrollRestoreFrame);
      scroll.anchorScrollRestoreFrame = null;
    }
    if (before.mode === "following") legendListRef.current?.cancelScroll();
  };

  // A run that starts while the live end is followed anchors its user message
  // near the top, unless the previous anchor has not been laid out yet.
  const [observedRun, setObservedRun] = useState<TimelineRunObservation | null>(null);
  const dispatchedUserItem =
    observedRun?.hydrated &&
    observedRun.threadKey === activeThreadKey &&
    activeActivityRun !== null &&
    observedRun.runId !== activeActivityRun.runId
      ? serverProjection?.visibleTurnItems.find(
          (row) => row.item.type === "user_message" && row.item.runId === activeActivityRun.runId,
        )
      : undefined;
  const runObservation = observeTimelineRun(observedRun, {
    threadKey: activeThreadKey,
    hydrated: !isServerThread || (serverProjection !== null && threadStatus === "live"),
    runId: activeActivityRun?.runId ?? null,
    queued: activeActivityRun?.status === "queued",
    messageId:
      dispatchedUserItem?.item.type === "user_message" ? dispatchedUserItem.item.messageId : null,
  });
  if (!sameRunObservation(runObservation.observation, observedRun)) {
    setObservedRun(runObservation.observation);
    const startedRunAnchor = runObservation.anchorMessageId;
    if (
      startedRunAnchor !== null &&
      startedRunAnchor !== explicitSend &&
      !anchorPending &&
      timelineLiveFollowEnabled
    ) {
      setShowScrollToBottom(false);
      setTimelineAnchor({ threadKey: activeThreadKey, messageId: startedRunAnchor });
    }
  }
  const timelineRealContentOverflowsViewport = () =>
    timelineContentOverflowsViewport(legendListRef.current?.getState(), {
      composerInset: composerTimelineInset,
      anchorOffset: CHAT_TIMELINE_ANCHOR_OFFSET,
    });
  const pageScrollControllerRef = useRef<ReturnType<typeof createPageScrollController> | null>(
    null,
  );
  const handlePageScrollStart = useStableCallback((key: PageScrollKey) => {
    if ((key === "PageUp" && timelineRealContentOverflowsViewport()) || !isTimelineAtLogicalEnd()) {
      // Through the viewport, so a running position restore stops too.
      viewportRef.current?.navigate({ releasesFollow: true });
    }
  });
  const onComposerPageScrollKeyUp = (key: string) => {
    pageScrollControllerRef.current?.handleKeyUp(key);
  };
  const onComposerPageScrollKeyUpStable = useStableCallback(onComposerPageScrollKeyUp);
  const onComposerPageScrollRelease = () => {
    pageScrollControllerRef.current?.releaseActiveKey();
  };
  const onComposerPageScrollReleaseStable = useStableCallback(onComposerPageScrollRelease);
  const followEnd = () => {
    // Stops a running position restore; follow itself is re-armed below.
    viewportRef.current?.navigate({ releasesFollow: false });
    followStore.dispatch(visit, { type: "followEnd" });
    visitScroll().showScrollDebouncer.cancel();
    setShowScrollToBottom(false);
    setTimelineAnchor(releaseChatTimelineAnchor);
  };
  const scrollToEnd = () => {
    followEnd();
    // The anchored end space must be gone before the scroll measures, or the
    // list lands short of the real end.
    requestAnimationFrame(() => {
      const list = legendListRef.current;
      const isCancelled = () =>
        readCurrentVisit() !== visit || readCurrentFollow().mode !== "following";
      if (!list || isCancelled()) return;
      void Promise.resolve(list.scrollToEnd?.({ animated: false })).then(() =>
        settleListScroll(
          list,
          measuredEndOffset,
          () => isCancelled() || legendListRef.current !== list,
        ),
      );
    });
  };
  const scrollToEndStable = useStableCallback(scrollToEnd);

  const boundaryScrollRef = useRef<{
    key: "Home" | "End";
    visit: TimelineFollowVisit;
    controller: AbortController;
  } | null>(null);
  const cancelBoundaryScroll = () => {
    boundaryScrollRef.current?.controller.abort();
    boundaryScrollRef.current = null;
  };
  const cancelBoundaryScrollStable = useStableCallback(cancelBoundaryScroll);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels a pending history fetch or scroll when its visit ends
  useLayoutEffect(
    () => () => {
      if (boundaryScrollRef.current?.visit === visit) cancelBoundaryScrollStable();
    },
    [visit, cancelBoundaryScrollStable],
  );

  const scrollToBoundary = (key: "Home" | "End") => {
    const viewport = viewportRef.current;
    const list = legendListRef.current;
    if (!viewport || !list || boundaryScrollRef.current?.key === key) return;
    if (key === "Home") viewport.navigate({ releasesFollow: true });
    else followEnd();
    const scroll = new AbortController();
    boundaryScrollRef.current = { key, visit, controller: scroll };
    void scrollToTimelineBoundary(viewport, list, key, scroll.signal, loadOldestHistory).finally(
      () => {
        if (boundaryScrollRef.current?.controller === scroll) boundaryScrollRef.current = null;
      },
    );
  };
  const scrollToBoundaryStable = useStableCallback(scrollToBoundary);
  const onComposerPageScrollKeyDown = (key: TimelineScrollKey, repeat: boolean) => {
    if (key === "Home" || key === "End") {
      if (
        !timelineRealContentOverflowsViewport() &&
        !loadOldestHistory &&
        timelineAnchorMessageId === null
      ) {
        return false;
      }
      if (repeat) return true;
      pageScrollControllerRef.current?.dispose();
      scrollToBoundaryStable(key);
      return true;
    }
    cancelBoundaryScroll();
    pageScrollControllerRef.current?.handleKeyDown(key);
    return true;
  };
  const onComposerPageScrollKeyDownStable = useStableCallback(onComposerPageScrollKeyDown);
  // The list does not follow footer layout, so the resting composer cannot scroll it. Growth
  // above the composer (a new notice) would cover the last rows instead.
  const followedInsetRef = useRef(composerTimelineInset);
  const dockGlideRef = useRef<TimelineGlide | null>(null);
  const scrollTopsRef = useRef<PaintedScrollTops>({ frame: null, now: 0, before: 0 });
  /** Call before publishing the inset of a dock that gained or lost a card. */
  const followDock = (timing: DockTiming) => {
    dockGlideRef.current?.stop();
    const node = viewportRef.current?.scrollNode;
    const tops = scrollTopsRef.current;
    dockGlideRef.current = node
      ? glideTimeline(
          node,
          tops.frame === document.timeline.currentTime ? tops.before : tops.now,
          timing,
          () => readCurrentFollow().mode === "following",
        )
      : null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the list after its bottom inset changes, before the frame paints
  useLayoutEffect(() => {
    const grew = composerTimelineInset > followedInsetRef.current;
    followedInsetRef.current = composerTimelineInset;
    const node = viewportRef.current?.scrollNode;
    if (!node || readCurrentFollow().mode !== "following") return;
    // A ride to the end aims at the new end by itself.
    if (grew && !boundaryScrollRef.current) {
      // In the same frame as the composer: waiting for the list leaves its last line covered.
      node.scrollTo({ top: measuredEndOffset(node), behavior: "instant" });
      scrollToEndStable();
    }
    dockGlideRef.current?.follow();
  }, [composerTimelineInset, readCurrentFollow, scrollToEndStable]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops watching list sizes when the thread or the chat goes
  useLayoutEffect(
    () => () => {
      dockGlideRef.current?.stop();
      dockGlideRef.current = null;
    },
    [
      // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A glide belongs to the thread it started in.
      activeThreadKey,
    ],
  );

  const handleNavigation = (navigation: TimelineNavigation) => {
    cancelBoundaryScroll();
    const awayFromEnd = () => resolveTimelineIsAtEnd(legendListRef.current?.getState()) === false;
    const releases = navigationReleasesFollow(navigation, {
      contentScrollsUp: timelineRealContentOverflowsViewport,
      awayFromEnd,
    });
    if (releases) releaseFollowForNavigation();
  };
  const handleNavigationStable = useStableCallback(handleNavigation);
  /**
   * Attached by the timeline's list ref callback, so follow hears the
   * viewport's navigation exactly as long as the scroll node exists.
   */
  const attachTimelineViewport = (viewport: TimelineViewport) => {
    viewportRef.current = viewport;
    const unsubscribe = viewport.subscribe(handleNavigationStable);
    const rememberScrollTop = () => {
      const { frame, now, before } = scrollTopsRef.current;
      const current = document.timeline.currentTime;
      scrollTopsRef.current = {
        frame: current,
        now: viewport.scrollNode.scrollTop,
        before: current === frame ? before : now,
      };
    };
    const followPrompt = (event: Event) => {
      const { id, now } = (event as CustomEvent<{ id: string; now: boolean }>).detail;
      setExplicitSend(id);
      if (now) scrollToEndStable();
    };
    viewport.scrollNode.addEventListener(FOLLOW_PROMPT, followPrompt);
    rememberScrollTop();
    viewport.scrollNode.addEventListener("scroll", rememberScrollTop, { passive: true });
    const controller = createPageScrollController({
      getContainer: () => viewport.scrollNode,
      getScrollPaddingBottomPx: followStore.readComposerOverlayHeight,
      onScrollStart: handlePageScrollStart,
    });
    pageScrollControllerRef.current = controller;
    return () => {
      unsubscribe();
      viewport.scrollNode.removeEventListener("scroll", rememberScrollTop);
      viewport.scrollNode.removeEventListener(FOLLOW_PROMPT, followPrompt);
      controller.dispose();
      cancelBoundaryScroll();
      if (pageScrollControllerRef.current === controller) pageScrollControllerRef.current = null;
      if (viewportRef.current === viewport) viewportRef.current = null;
      const scroll = visitScrollRef.current;
      scroll?.releaseAnchorScrollHold?.();
      if (scroll) scroll.releaseAnchorScrollHold = null;
    };
  };

  const onTimelineAnchorReady = (messageId: MessageId, anchorIndex: number) => {
    setLaidOutAnchor(messageId);
    const scroll = visitScroll();
    if (scroll.positionedAnchor === messageId) {
      return;
    }
    stopAnchorPositioning(scroll);
    scroll.positionedAnchor = messageId;
    // The positioning scroll moves up when the anchor sits above the view.
    const releaseHold = viewportRef.current?.holdProgrammaticScroll() ?? (() => {});
    scroll.releaseAnchorScrollHold = releaseHold;
    const isPositioning = () =>
      scroll.positionedAnchor === messageId && listShowsMessage(legendListRef.current, messageId);
    // Releasing is idempotent, so an attempt that is no longer current (the
    // thread switched, the user navigated) always lets go of its own hold.
    const abandon = () => {
      releaseHold();
      if (scroll.positionedAnchor === messageId) stopAnchorPositioning(scroll);
    };
    const positionAnchor = (remainingAttempts: number) => {
      requestAnimationFrame(() => {
        if (!isPositioning()) {
          abandon();
          return;
        }
        const list = legendListRef.current;
        if (!list) {
          if (remainingAttempts > 0) {
            positionAnchor(remainingAttempts - 1);
          } else {
            abandon();
          }
          return;
        }
        // LegendList waits for queued layout and the animation before resolving.
        void list
          .scrollToIndex({
            index: anchorIndex,
            animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
            viewPosition: 0,
            viewOffset: CHAT_LIST_ANCHOR_OFFSET,
          })
          .then(() => {
            if (legendListRef.current === list && isPositioning()) {
              scroll.settledAnchor = messageId;
              releaseHold();
              scroll.releaseAnchorScrollHold = null;
            } else {
              abandon();
            }
          });
      });
    };
    requestAnimationFrame(() => positionAnchor(12));
  };
  const onTimelineAnchorReadyStable = useStableCallback(onTimelineAnchorReady);
  const onTimelineAnchorSizeChanged = (messageId: MessageId) => {
    const scroll = visitScroll();
    if (scroll.settledAnchor !== messageId || readFollow().mode === "following") {
      return;
    }
    const scrollOffset = legendListRef.current?.getState().scroll;
    if (scrollOffset === undefined) {
      return;
    }
    if (scroll.pendingAnchorScrollRestore === null) {
      scroll.pendingAnchorScrollRestore = { messageId, offset: scrollOffset };
    }
    if (scroll.anchorScrollRestoreFrame !== null) {
      return;
    }
    scroll.anchorScrollRestoreFrame = requestAnimationFrame(() => {
      scroll.anchorScrollRestoreFrame = null;
      const pending = scroll.pendingAnchorScrollRestore;
      scroll.pendingAnchorScrollRestore = null;
      if (pending && scroll.settledAnchor === pending.messageId) {
        const list = legendListRef.current;
        const currentScrollOffset = list?.getState().scroll;
        if (
          typeof currentScrollOffset === "number" &&
          Math.abs(currentScrollOffset - pending.offset) <= 2
        ) {
          void list?.scrollToOffset({ offset: pending.offset, animated: false });
        }
      }
    });
  };
  const onTimelineAnchorSizeChangedStable = useStableCallback(onTimelineAnchorSizeChanged);

  // The list ignores footer layout, so a new queued turn or status line there would land
  // under the composer. Follow it when the reader was following the end.
  const onTimelineFooterGrow = () => {
    if (readFollow().mode !== "following") return;
    const node = viewportRef.current?.scrollNode;
    // Before this frame paints: waiting for the list shows the new line under the composer first.
    node?.scrollTo({ top: measuredEndOffset(node), behavior: "instant" });
    scrollToEndStable();
  };
  const onTimelineFooterGrowStable = useStableCallback(onTimelineFooterGrow);

  const onIsAtEndChange = (isAtEnd: boolean) => {
    const scroll = visitScroll();
    if (!isAtEnd && readFollow().mode === "following") {
      scroll.showScrollDebouncer.cancel();
      setShowScrollToBottom(false);
      return;
    }
    const { before, after } = followStore.dispatch(visit, {
      type: isAtEnd ? "reachedEnd" : "leftEnd",
    });
    if (after === before) return;
    if (after.mode === "following") {
      setTimelineAnchor(releaseChatTimelineAnchor);
      scroll.showScrollDebouncer.cancel();
      setShowScrollToBottom(false);
    } else {
      scroll.showScrollDebouncer.maybeExecute();
    }
  };
  const onIsAtEndChangeStable = useStableCallback(onIsAtEndChange);

  // timelineEntries leave out reasoning rows (their text is not in the
  // structure), and reasoning counts as tool activity, like any work row.
  const runningTurnHasReasoning =
    activeRunningTurnId !== null &&
    serverProjection?.visibleTurnItems.some(
      (row) => row.item.type === "reasoning" && row.item.runId === activeRunningTurnId,
    ) === true;
  // Z: the release scrolls, and that scroll must follow the commit that drops
  // the anchored end space; the trigger is streamed thread data. A
  // totalSize listener cannot replace it: the anchored end space can already
  // be 0, so dropping it changes no size and no list event fires.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the timeline to the end after the commit that drops anchored end space
  useLayoutEffect(() => {
    if (timelineAnchorMessageId === null || !timelineLiveFollowEnabled) return;
    if (
      runningTurnHasReasoning ||
      shouldReleaseTimelineAnchorForToolActivity({
        anchorMessageId: timelineAnchorMessageId,
        liveFollowEnabled: timelineLiveFollowEnabled,
        runningTurnId: activeRunningTurnId,
        timelineEntries,
      })
    ) {
      scrollToEndStable();
    }
  }, [
    activeRunningTurnId,
    runningTurnHasReasoning,
    scrollToEndStable,
    timelineAnchorMessageId,
    timelineEntries,
    timelineLiveFollowEnabled,
  ]);

  /** An explicit send follows the real end. Keep a later run echo from anchoring it again. */
  const anchorNewTurn = (threadKey: string, messageId: MessageId) => {
    if (boundaryScrollRef.current?.visit === visit) cancelBoundaryScroll();
    setExplicitSend(messageId);
    if (threadKey === activeThreadKey) scrollToEndStable();
    else setTimelineAnchor({ threadKey, messageId });
  };

  return {
    showScrollToBottom,
    timelineLiveFollowEnabled,
    onComposerPageScrollKeyDownStable,
    onComposerPageScrollKeyUpStable,
    onComposerPageScrollReleaseStable,
    scrollToEnd: scrollToEndStable,
    scrollToBoundary: scrollToBoundaryStable,
    onTimelineAnchorReadyStable,
    onTimelineAnchorSizeChangedStable,
    onTimelineFooterGrowStable,
    onIsAtEndChangeStable,
    anchorNewTurn,
    attachTimelineViewport,
    attachComposerOverlay: followStore.attachComposerOverlay,
    followDock,
  };
}
