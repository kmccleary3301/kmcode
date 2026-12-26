import { EnvironmentId } from "@t3tools/contracts";
import type { TranscriptStyle } from "@t3tools/contracts/settings";
import type { LegendListRef } from "@legendapp/list/react";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useGT, useMessages } from "gt-react";
import { PauseIcon, PlayIcon } from "lucide-react";

import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import { useTheme } from "../../hooks/useTheme";
import { ARRIVE_EASING, FEEDBACK_MS, MOTION_MS, motionPreference } from "../../lib/motion";
import { observeIntersection } from "../../lib/observeIntersection";
import { MessagesTimeline } from "../chat/MessagesTimeline";
import { ScrollToEndButton } from "../chat/TimelineOverlays";
import { TRANSCRIPT_STYLE_OPTIONS } from "../chat/transcriptStyle";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { replayAt, replayDuration } from "./transcriptPreviewReplay";
import { useReplayViewport } from "./useReplayViewport";

const PREVIEW_THREAD_KEY = "transcript-style-preview";
const PREVIEW_ENVIRONMENT_ID = EnvironmentId.make(PREVIEW_THREAD_KEY);
const PREVIEW_STYLES = ["minimal", "minimal-plus", "km", "terminal"] as const;
const SPEEDS = [1, 4, 16];
const noop = () => {};

function playbackTime(ms: number) {
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
}

function TranscriptReplay({ style }: { readonly style: TranscriptStyle }) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const listRef = useRef<LegendListRef | null>(null);
  const viewport = useReplayViewport(listRef);
  const panel = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [speed, setSpeed] = useState(1);
  const [{ position, playing }, setPlayback] = useState({
    position: replayDuration,
    playing: false,
  });
  const { visibleTurnItems, latestRun } = replayAt(position, speed);
  const entries = useIncrementalTimelineEntries(PREVIEW_THREAD_KEY, {
    visibleTurnItems,
    optimisticMessages: [],
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drive the recording from elapsed time, not the number of timer callbacks delivered.
  useEffect(() => {
    const element = panel.current;
    if (!playing || !element) return;
    let previous = performance.now();
    const timer = window.setInterval(
      () => {
        const now = performance.now();
        const step = (now - previous) * speed;
        previous = now;
        setPlayback((current) => {
          if (!current.playing) return current;
          const next = Math.min(replayDuration, current.position + step);
          return { position: next, playing: next < replayDuration };
        });
      },
      speed === 1 ? 50 : 1000 / 30,
    );
    const pause = () => setPlayback((current) => ({ ...current, playing: false }));
    const stop = observeIntersection(element, (entry) => {
      if (!entry.isIntersecting) pause();
    });
    document.addEventListener("visibilitychange", pause);
    return () => {
      window.clearInterval(timer);
      stop();
      document.removeEventListener("visibilitychange", pause);
    };
  }, [playing, speed]);

  const seek = (next: number, play: boolean) => {
    setPlayback({ position: next, playing: play });
    viewport.jumpToEnd();
  };
  /** The finished recording leaves before its first moment comes in, so neither cuts to the other. */
  const restart = async (instant: boolean) => {
    const view = stage.current;
    const node = view && !instant && motionPreference(view) !== "off" ? view : null;
    const leaving = node?.animate([{}, { opacity: 0 }], {
      duration: FEEDBACK_MS,
      easing: ARRIVE_EASING,
      fill: "forwards",
    });
    await leaving?.finished;
    flushSync(() => seek(0, true));
    leaving?.cancel();
    node?.animate([{ opacity: 0 }, {}], { duration: MOTION_MS, easing: ARRIVE_EASING });
  };
  const atEnd = position === replayDuration;
  const action = playing ? gt`Pause recording` : atEnd ? gt`Play preview` : gt`Resume`;
  return (
    <div
      ref={panel}
      className="@container min-w-0 overflow-hidden rounded-md border border-border bg-background"
      data-t3-part="transcript-style-preview"
    >
      <div className="flex items-center gap-2 border-b border-border bg-muted/20 px-2 py-1.5 @md:gap-3">
        <Button
          size="compact"
          variant="ghost"
          aria-label={action}
          title={action}
          onClick={(event) => {
            if (atEnd) void restart(event.detail === 0);
            else setPlayback({ position, playing: !playing });
          }}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
          <span className="hidden min-w-24 @md:inline">{action}</span>
        </Button>
        <input
          type="range"
          className="h-7 min-w-0 flex-1 cursor-pointer appearance-none accent-primary focus-visible:outline-ring [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary [&::-moz-range-thumb]:size-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary forced-colors:appearance-auto forced-colors:[&::-webkit-slider-thumb]:appearance-auto"
          style={{
            background: `linear-gradient(to right, var(--primary) ${(position / replayDuration) * 100}%, var(--muted-foreground) 0%) center / 100% 3px no-repeat`,
          }}
          dir="ltr"
          aria-label={gt`Recording playback position`}
          aria-valuetext={playbackTime(position)}
          min={0}
          max={replayDuration}
          step="any"
          value={position}
          onChange={(event) => seek(event.currentTarget.valueAsNumber, false)}
        />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums" dir="ltr">
          {playbackTime(position)}
          <span className="hidden @sm:inline"> / {playbackTime(replayDuration)}</span>
        </span>
        <ToggleGroup
          aria-label={gt`Speed`}
          variant="segmented"
          value={[String(speed)]}
          onValueChange={([next]) => {
            if (next) setSpeed(Number(next));
          }}
        >
          {SPEEDS.map((rate) => (
            <Toggle key={rate} value={String(rate)}>
              {rate}×
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <div ref={stage} className="relative h-120 overflow-hidden">
        <MessagesTimeline
          transcriptStyle={style}
          isWorking={latestRun !== null}
          listRef={listRef}
          timelineEntries={entries}
          latestRun={latestRun}
          turnDiffSummaries={[]}
          routeThreadKey={PREVIEW_THREAD_KEY}
          onOpenThread={noop}
          supportsConversationRollback={false}
          onRevertToTurnCount={noop}
          isRevertingCheckpoint={false}
          onImageExpand={noop}
          activeThreadEnvironmentId={PREVIEW_ENVIRONMENT_ID}
          markdownCwd={undefined}
          resolvedTheme={resolvedTheme}
          timestampFormat="locale"
          workspaceRoot={undefined}
          runs={[]}
          anchorMessageId={null}
          onAnchorReady={noop}
          onAnchorSizeChanged={noop}
          contentInsetEndAdjustment={0}
          onIsAtEndChange={noop}
          liveFollowEnabled={!viewport.detached}
          onViewportAttach={viewport.attach}
          replaySpeed={speed}
          seekingReplay={!playing && !atEnd}
          announceTurnStatus={false}
          emptyPlaceholderInset={0}
        />
        {viewport.detached ? (
          <ScrollToEndButton summary={null} bottom={4} onScrollToEnd={viewport.jumpToEnd} />
        ) : null}
      </div>
    </div>
  );
}

export function TranscriptStylePicker(props: {
  readonly value: TranscriptStyle;
  readonly onChange: (value: TranscriptStyle) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <ToggleGroup
        aria-label={gt`Transcript style`}
        variant="segmented"
        value={[props.value]}
        onValueChange={(next) => {
          const value = PREVIEW_STYLES.find((style) => style === next[0]);
          if (value !== undefined) props.onChange(value);
        }}
      >
        {PREVIEW_STYLES.map((style) => (
          <Toggle key={style} value={style}>
            {m(TRANSCRIPT_STYLE_OPTIONS[style].label)}
          </Toggle>
        ))}
      </ToggleGroup>
      <TranscriptReplay style={props.value} />
    </div>
  );
}
