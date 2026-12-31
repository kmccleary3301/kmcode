import { useReleasingSharedObjectWithLifecycle } from "expo";
import { createAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFullscreenVideoOpen, useMediaAudioSessionHold } from "../../lib/videoAudioSession";
import {
  acquireAudioSession,
  activateAudioSession,
  disposeAudioPlayer,
  isAudioSessionOwner,
  pauseAudioPlayer,
  releaseAudioSession,
} from "../../lib/audioSession";

export function usePlaybackAudioPlayer(props: {
  readonly resolveUri: () => Promise<{
    readonly url: string;
    readonly fileRevision?: string;
  } | null>;
  readonly revisioned?: boolean;
  readonly onPlaybackStart?: () => void;
  readonly onPlaybackActivityChange?: (active: boolean) => void;
}) {
  const { onPlaybackActivityChange } = props;
  // An empty source keeps native buffering off until the user explicitly plays.
  const player = useReleasingSharedObjectWithLifecycle(
    {
      factory: () => createAudioPlayer(null, { updateInterval: 250 }),
      release: disposeAudioPlayer,
    },
    [],
  );
  const status = useAudioPlayerStatus(player);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [startTime, setStartTime] = useState(0);
  const active = useRef(true);
  // ExoPlayer reports isLoaded=false during seeks, even with a valid source.
  const source = useRef<{ readonly fileRevision?: string } | null>(null);
  const audioToken = useRef<ReturnType<typeof acquireAudioSession> | null>(null);
  const [playbackRequested, setPlaybackRequested] = useState(false);
  const release = () => {
    if (audioToken.current) {
      void releaseAudioSession(audioToken.current).catch(() => {});
      audioToken.current = null;
    }
  };
  const cancel = () => {
    setPlaybackRequested(false);
    setLoading(false);
    release();
  };
  const pause = () => {
    cancel();
    pauseAudioPlayer(player);
  };
  useMediaAudioSessionHold(status.playing);
  const fullscreenVideoOpen = useFullscreenVideoOpen();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the play request on fullscreen video, finish or error, and pauses the player for fullscreen
  useEffect(() => {
    if (fullscreenVideoOpen || status.didJustFinish || status.error) {
      // oxlint-disable-next-line react/set-state-in-effect -- Native completion and fullscreen takeover invalidate the pending playback request.
      cancel();
    }
    if (status.didJustFinish || status.error) onPlaybackActivityChange?.(false);
    if (fullscreenVideoOpen) pauseAudioPlayer(player);
  }, [
    fullscreenVideoOpen,
    status.didJustFinish,
    status.error,
    player,
    cancel,
    onPlaybackActivityChange,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to AppState to pause audio in the background and releases the audio session on cleanup
  useEffect(() => {
    active.current = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") pause();
    });
    return () => {
      active.current = false;
      release();
      subscription.remove();
    };
  }, [pause, release]);
  const toggle = () => {
    if (status.playing || audioToken.current) return pause();
    const token = acquireAudioSession("playback", pause, () => {
      try {
        pauseAudioPlayer(player);
      } catch {}
    });
    if (!isAudioSessionOwner(token)) return;
    props.onPlaybackStart?.();
    onPlaybackActivityChange?.(true);
    audioToken.current = token;
    setPlaybackRequested(true);
    const isCurrentRequest = () =>
      audioToken.current === token &&
      isAudioSessionOwner(token) &&
      AppState.currentState === "active";
    setLoading(true);
    setError(false);
    void Promise.resolve()
      .then(async () => {
        if (!isCurrentRequest()) return;
        if (!source.current || status.error || error) {
          const resolved = await props.resolveUri();
          if (!isCurrentRequest()) return;
          if (!resolved) {
            cancel();
            onPlaybackActivityChange?.(false);
            setError(true);
            return;
          }
          player.replace({ uri: resolved.url });
          source.current = resolved;
          if (startTime > 0) {
            await player.seekTo(startTime);
            if (isCurrentRequest()) setStartTime(0);
          }
        } else if (
          status.didJustFinish ||
          (status.duration > 0 && status.currentTime >= status.duration)
        ) {
          // A workspace recording can be overwritten at the same path; replay loads the new bytes.
          const resolved = props.revisioned ? await props.resolveUri() : null;
          if (!isCurrentRequest()) return;
          if (props.revisioned && !resolved) {
            cancel();
            onPlaybackActivityChange?.(false);
            setError(true);
            return;
          }
          if (
            resolved &&
            (!resolved.fileRevision || resolved.fileRevision !== source.current.fileRevision)
          ) {
            player.replace({ uri: resolved.url });
            source.current = resolved;
          } else {
            await player.seekTo(0);
          }
        }
        if (!isCurrentRequest()) return;
        await activateAudioSession(token);
        if (isCurrentRequest()) player.play();
      })
      .catch(() => {
        if (isCurrentRequest()) {
          cancel();
          onPlaybackActivityChange?.(false);
          setError(true);
        }
      })
      .finally(() => {
        if (isCurrentRequest()) setLoading(false);
      });
  };
  const seek = (time: number) => {
    if (!source.current) {
      setStartTime(time);
      return;
    }
    void player.seekTo(time).catch(() => {
      if (active.current) {
        pause();
        onPlaybackActivityChange?.(false);
        setError(true);
      }
    });
  };
  return {
    isLoaded: status.isLoaded && !status.error,
    duration: Number.isFinite(status.duration) && status.duration > 0 ? status.duration : 0,
    currentTime:
      status.isLoaded && Number.isFinite(status.currentTime) ? status.currentTime : startTime,
    playing: playbackRequested || status.playing,
    busy: loading || (playbackRequested && (!status.isLoaded || status.isBuffering)),
    failed: error || Boolean(status.error),
    toggle,
    pause,
    seek,
    speed,
    changeSpeed: (rate: number) => {
      player.setPlaybackRate(rate);
      setSpeed(rate);
    },
  };
}
