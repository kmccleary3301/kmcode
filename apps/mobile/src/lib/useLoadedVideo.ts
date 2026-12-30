import { useEvent } from "expo";
import { useVideoPlayer } from "expo-video";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { createAudioPlaybackSession } from "./audioSession";
import { useMediaVideoPlayback } from "./useMediaVideoPlayback";

/** A native player with its source, from the moment there is an address to load. */
export function useLoadedVideo(props: {
  readonly uri: string | null;
  readonly resolvePlaybackUri?: (() => Promise<string | null>) | undefined;
  readonly paused: boolean;
  readonly visible: boolean;
  /** False once it was stopped before it could begin. */
  readonly starts?: boolean;
  readonly onPlaybackStart?: (() => void) | undefined;
}) {
  // A source that signs or reconnects has no address for a while; the player keeps what it has.
  const [addressed, setAddressed] = useState(props.uri !== null);
  if (!addressed && props.uri !== null) setAddressed(true);
  const [attempt, setAttempt] = useState(0);
  // Expo's Android player also reports completed playback as idle.
  const [loadState, setLoadState] = useState<"pending" | "complete" | "error">("pending");
  const player = useVideoPlayer(null, (player) => {
    player.staysActiveInBackground = false;
    player.preservesPitch = true;
    player.bufferOptions = { preferredForwardBufferDuration: 5 };
  });
  const playback = createAudioPlaybackSession(player, true);
  const { active, fullscreen, createPlayRequest, onFullscreenEnter, onFullscreenExit } =
    useMediaVideoPlayback(player, props, playback);
  const previousPlaybackRequested = useRef(false);
  const onPlaybackStart = useEffectEvent(() => props.onPlaybackStart?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native video player events to keep the shared audio session in step
  useEffect(() => {
    const subscription = player.addListener("playingChange", ({ isPlaying }) => {
      if (isPlaying && !active.current && !fullscreen.current) playback.pause();
      else playback.playingChanged(isPlaying);
    });
    const requested = player.addListener("playbackRequestedChange", ({ isPlaybackRequested }) => {
      const wasPlaybackRequested = previousPlaybackRequested.current;
      previousPlaybackRequested.current = isPlaybackRequested;
      if (!isPlaybackRequested) {
        if (playback.requested) playback.pause();
      } else if (!active.current && !fullscreen.current) playback.pause();
      else {
        if (!wasPlaybackRequested) onPlaybackStart();
        playback.playingChanged(true);
      }
    });
    const ended = player.addListener("playToEnd", () => playback.pause());
    const failed = player.addListener("statusChange", ({ status }) => {
      if (status === "error") playback.pause();
    });
    return () => {
      subscription.remove();
      requested.remove();
      ended.remove();
      failed.remove();
      playback.pause();
      previousPlaybackRequested.current = false;
    };
  }, [active, fullscreen, player, playback]);
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const starts = useEffectEvent(() => props.starts !== false);
  const loadSource = useEffectEvent(async (signal: AbortSignal) => {
    const playIfUninterrupted = createPlayRequest();
    const uri = props.resolvePlaybackUri ? await props.resolvePlaybackUri() : props.uri;
    if (signal.aborted) return;
    if (uri === null) throw new Error("Video unavailable");
    playback.pause();
    previousPlaybackRequested.current = false;
    await player.replaceAsync({ uri, contentType: "progressive" });
    if (!signal.aborted && starts()) await playIfUninterrupted();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the video source into the native player and aborts the load on cleanup
  useEffect(() => {
    if (!addressed) return;
    const controller = new AbortController();
    // oxlint-disable-next-line react/set-state-in-effect -- Starting a native media load publishes pending before its async result.
    setLoadState("pending");
    // A renewed signature is used on Retry, not as a reason to reset the native player.
    void loadSource(controller.signal).then(
      () => {
        if (!controller.signal.aborted) setLoadState("complete");
      },
      () => {
        if (!controller.signal.aborted) setLoadState("error");
      },
    );
    return () => controller.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Retry (attempt) reloads the source into the same player.
  }, [player, addressed, attempt]);

  return {
    player,
    playback,
    failed: loadState === "error" || (loadState === "complete" && status === "error"),
    loading: loadState === "pending" || status === "loading",
    retry: () => setAttempt((value) => value + 1),
    onFullscreenEnter,
    onFullscreenExit,
  };
}

export type LoadedVideo = ReturnType<typeof useLoadedVideo>;
