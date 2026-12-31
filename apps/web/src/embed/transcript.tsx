import type { LegendListRef } from "@legendapp/list/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { EnvironmentId } from "@t3tools/contracts";
import { StrictMode, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";

import "../index.css";
import "./page.css";

import { MessagesTimeline } from "../components/chat/MessagesTimeline";
import { type RecordedRun, RecordedTranscriptCtx } from "../components/chat/recordedTranscript";
import { rememberTimelinePosition } from "../components/chat/timelineScrollAnchoring";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { AnchoredToastProvider, ToastProvider } from "../components/ui/toast";
import { useIncrementalTimelineEntries } from "../hooks/useIncrementalTimelineEntries";
import { useTheme } from "../hooks/useTheme";
import { I18nProvider } from "../i18n/I18nProvider";
import { startI18n, whenLocaleReady } from "../i18n/runtime";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { applyEmbedTheme, type EmbedTheme } from "./theme";
import { everythingOpen, runIdOf, transcriptItems, type TranscriptTurn } from "./transcriptItems";

export interface TranscriptOptions {
  readonly element: HTMLElement;
  readonly theme: EmbedTheme;
  readonly turns: readonly TranscriptTurn[];
  /** Whether every step starts open. */
  readonly open?: boolean | undefined;
  /** Draws in the margin beside a turn while the turn is on screen. Returns what takes it away. */
  readonly aside?: ((turnId: string, element: HTMLElement) => () => void) | undefined;
}

export interface EmbeddedTranscript {
  readonly setTurns: (turns: readonly TranscriptTurn[]) => void;
  /** Opens or folds every step. */
  readonly setOpen: (open: boolean) => void;
  readonly setTheme: (theme: EmbedTheme) => void;
  readonly dispose: () => void;
}

// No environment answers to it, so a row that would ask one for something gets nothing.
const NO_ENVIRONMENT = EnvironmentId.make("recorded-transcript");
const NONE: readonly never[] = [];
const ignore = () => {};

let transcripts = 0;

function Aside({
  draw,
  turnId,
}: {
  readonly draw: NonNullable<TranscriptOptions["aside"]>;
  readonly turnId: string;
}) {
  const element = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lends the page an element of the margin for as long as the turn is mounted
  useLayoutEffect(
    () => (element.current ? draw(turnId, element.current) : undefined),
    [draw, turnId],
  );
  return <div ref={element} />;
}

function Transcript({
  turns,
  open,
  aside,
  name,
}: Pick<TranscriptOptions, "turns" | "aside"> & { readonly open: boolean; readonly name: string }) {
  const { resolvedTheme } = useTheme();
  const listRef = useRef<LegendListRef | null>(null);
  const items = transcriptItems(turns);
  const entries = useIncrementalTimelineEntries(name, {
    visibleTurnItems: items,
    optimisticMessages: NONE,
  });
  const runs = new Map(
    turns.map((turn): [ReturnType<typeof runIdOf>, RecordedRun] => [
      runIdOf(turn.id),
      { label: turn.label, aside: aside ? <Aside draw={aside} turnId={turn.id} /> : null },
    ]),
  );
  // A timeline starts from what it remembers of its thread, so opening or folding every step starts
  // one over: with everything remembered as open, or with nothing remembered.
  const [timeline, setTimeline] = useState({ open: false, key: `${name}:0`, count: 0 });
  if (timeline.open !== open) {
    const count = timeline.count + 1;
    const key = `${name}:${count}`;
    if (open) {
      const disclosures = everythingOpen(entries);
      rememberTimelinePosition(
        key,
        { rowId: "", offsetWithinRow: 0, scrollOffset: 0, atEnd: false, disclosures },
        false,
      );
    }
    setTimeline({ open, key, count });
  }
  return (
    <RecordedTranscriptCtx value={runs}>
      <MessagesTimeline
        key={timeline.key}
        listRef={listRef}
        timelineEntries={entries}
        isWorking={false}
        latestRun={null}
        runs={NONE}
        turnDiffSummaries={NONE}
        routeThreadKey={timeline.key}
        activeThreadEnvironmentId={NO_ENVIRONMENT}
        resolvedTheme={resolvedTheme}
        timestampFormat="locale"
        markdownCwd={undefined}
        workspaceRoot={undefined}
        supportsConversationRollback={false}
        isRevertingCheckpoint={false}
        announceTurnStatus={false}
        anchorMessageId={null}
        contentInsetEndAdjustment={0}
        emptyPlaceholderInset={0}
        liveFollowEnabled={false}
        onOpenThread={ignore}
        onRevertToTurnCount={ignore}
        onImageExpand={ignore}
        onAnchorReady={ignore}
        onAnchorSizeChanged={ignore}
        onIsAtEndChange={ignore}
      />
    </RecordedTranscriptCtx>
  );
}

/** Draws a recorded agent in the app's own timeline. It opens no connection and keeps nothing. */
export async function startTranscript({
  element,
  theme,
  turns,
  open = false,
  aside,
}: TranscriptOptions): Promise<EmbeddedTranscript> {
  applyEmbedTheme(theme);
  startI18n();
  await whenLocaleReady();
  const name = `recorded-transcript-${++transcripts}`;
  let shown = { turns, open };
  let redraw = ignore;
  const subscribe = (listener: () => void) => {
    redraw = listener;
    return () => {
      redraw = ignore;
    };
  };
  function View() {
    const { turns, open } = useSyncExternalStore(subscribe, () => shown);
    return (
      <ToastProvider>
        <AnchoredToastProvider>
          <SharedTooltipProvider>
            <Transcript turns={turns} open={open} name={name} aside={aside} />
          </SharedTooltipProvider>
        </AnchoredToastProvider>
      </ToastProvider>
    );
  }
  // The timeline asks where it is. It is nowhere: one route, and no address of the page's.
  const router = createRouter({
    routeTree: createRootRoute({ component: View }),
    history: createMemoryHistory(),
  });
  await router.load();
  const node = document.createElement("div");
  node.className = "h-full";
  node.dataset.t3App = "";
  node.dataset.t3RecordedTranscript = "";
  element.append(node);
  const root = createRoot(node);
  root.render(
    <StrictMode>
      <I18nProvider>
        <AppAtomRegistryProvider>
          <RouterProvider router={router} />
        </AppAtomRegistryProvider>
      </I18nProvider>
    </StrictMode>,
  );
  const change = (next: Partial<typeof shown>) => {
    shown = { ...shown, ...next };
    redraw();
  };
  return {
    setTurns: (next) => change({ turns: next }),
    setOpen: (next) => change({ open: next }),
    setTheme: applyEmbedTheme,
    dispose: () => {
      root.unmount();
      node.remove();
    },
  };
}
