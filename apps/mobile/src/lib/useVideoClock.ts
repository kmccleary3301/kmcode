import type { VideoPlayer } from "expo-video";
import { useEffect, useState } from "react";
import {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { useStableCallback } from "./useStableCallback";

/** The player tells its time this often; between, the clock runs by itself on the UI thread. */
const REPORT_SECONDS = 0.25;
/** A report that is off by less than this is only late. */
const DRIFT_SECONDS = 0.15;
/** A time that was on its way when the finger let go is from before the seek. */
const STALE_MS = 300;
/** The last frame can be looked at without ending the video. */
const END_SECONDS = 0.05;

const setReportInterval = (player: VideoPlayer) => {
  player.timeUpdateEventInterval = REPORT_SECONDS;
};
const seekPlayer = (player: VideoPlayer, seconds: number) => {
  player.currentTime = seconds;
};
/** Seeks come faster than a video can be decoded, so the player shows what it can keep up with. */
const setScrubbing = (player: VideoPlayer, scrubbingModeEnabled: boolean) => {
  player.scrubbingModeOptions = { scrubbingModeEnabled };
};

/** Where a video is, frame by frame, and the ways to move it. */
export function useVideoClock(player: VideoPlayer) {
  const position = useSharedValue(0);
  const duration = useSharedValue(0);
  const buffered = useSharedValue(0);
  const loaded = useSharedValue(0);
  const rate = useSharedValue(1);
  const running = useSharedValue(false);
  const held = useSharedValue(false);
  const staleUntil = useSharedValue(0);
  const [length, setLength] = useState(0);
  const [ended, setEnded] = useState(false);
  const [scrubbing, setHeld] = useState(false);

  const runFrom = (seconds: number) => {
    "worklet";
    cancelAnimation(position);
    position.set(seconds);
    const left = duration.get() - seconds;
    if (!running.get() || held.get() || left <= 0) return;
    position.set(
      withTiming(duration.get(), {
        duration: (left * 1000) / rate.get(),
        easing: Easing.linear,
        reduceMotion: ReduceMotion.Never,
      }),
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native player events for the clock the UI thread runs
  useEffect(() => {
    setReportInterval(player);
    const subscriptions = [
      player.addListener("sourceLoad", (source) => {
        setLength(source.duration);
        scheduleOnUI(() => {
          duration.set(source.duration);
          runFrom(position.get());
        });
      }),
      player.addListener("playingChange", ({ isPlaying }) => {
        if (isPlaying) setEnded(false);
        scheduleOnUI(() => {
          running.set(isPlaying);
          runFrom(position.get());
        });
      }),
      player.addListener("playbackRateChange", ({ playbackRate }) =>
        scheduleOnUI(() => {
          rate.set(playbackRate);
          runFrom(position.get());
        }),
      ),
      player.addListener("timeUpdate", ({ currentTime, bufferedPosition }) =>
        scheduleOnUI(() => {
          const ahead = Math.max(bufferedPosition, 0);
          if (ahead !== loaded.get()) buffered.set(withTiming(ahead, { duration: 200 }));
          loaded.set(ahead);
          if (held.get() || Date.now() < staleUntil.get()) return;
          if (Math.abs(position.get() - currentTime) > DRIFT_SECONDS * rate.get()) {
            runFrom(currentTime);
          }
        }),
      ),
      player.addListener("playToEnd", () => {
        // A player with nothing to play yet is at its end too.
        if (player.duration <= 0) return;
        setEnded(true);
        scheduleOnUI(() => {
          if (!held.get()) runFrom(duration.get());
        });
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the shared values and the worklet over them never change
  }, [player]);

  const seek = useStableCallback((seconds: number) => {
    setEnded(false);
    seekPlayer(player, seconds);
  });
  const hold = useStableCallback((down: boolean) => {
    setHeld(down);
    setScrubbing(player, down);
  });
  const jump = (seconds: number) => {
    "worklet";
    const next = Math.min(Math.max(seconds, 0), Math.max(duration.get() - END_SECONDS, 0));
    staleUntil.set(Date.now() + STALE_MS);
    runFrom(next);
    scheduleOnRN(seek, next);
  };
  return {
    position,
    duration,
    buffered,
    length,
    ended,
    scrubbing,
    /** A finger takes the video, moves it, and lets it go on from there. */
    grab: () => {
      "worklet";
      held.set(true);
      cancelAnimation(position);
      scheduleOnRN(hold, true);
    },
    jump,
    release: () => {
      "worklet";
      held.set(false);
      staleUntil.set(Date.now() + STALE_MS);
      scheduleOnRN(hold, false);
    },
    skip: (seconds: number) => scheduleOnUI(() => jump(position.get() + seconds)),
    restart: () => {
      seek(0);
      scheduleOnUI(() => jump(0));
    },
  };
}

export type VideoClock = ReturnType<typeof useVideoClock>;
