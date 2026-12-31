import { useEvent } from "expo";
import { VideoView, type VideoPlayer } from "expo-video";
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_EASING } from "../../lib/easing";
import type { AttachPreviewFile, MediaActionsSource } from "../../lib/mediaActionsSource";
import { PictureTwin } from "../../lib/presentationSources";
import { usePreviewPresentation } from "../../lib/previewPresentation";
import { useLoadedVideo, type LoadedVideo } from "../../lib/useLoadedVideo";
import { useVideoClock } from "../../lib/useVideoClock";
import { cachedVideoThumbnail } from "../../lib/videoThumbnails";
import { useMediaActions } from "../../state/mediaActions";
import { MediaPreviewHeader } from "../MediaPreviewHeader";
import { SymbolView } from "./AppSymbol";
import { AppText } from "./AppText";
import { MediaViewer, ViewerFrame, type Size, type ViewerPageProps } from "./MediaViewer";
import { PressScale } from "./PressScale";
import { VideoControls } from "./VideoControls";

/** A drag across the screen moves a long video by this much, and a short one from end to end. */
const SLIDE_SECONDS = 90;
/** The badge of the poster is gone after this much of the flight. */
const BADGE_GONE = 0.3;
/** On the way back the poster is whole again a little before it stands on the page. */
const POSTER_BACK = 1.4;

const setRate = (player: VideoPlayer, rate: number) => {
  player.playbackRate = rate;
};
const setMuted = (player: VideoPlayer, muted: boolean) => {
  player.muted = muted;
};

/** The poster's play badge leaves with the flight instead of with its first frame. */
function PosterBadge(props: { readonly page: ViewerPageProps }) {
  const { motion, screen } = props.page;
  const style = useAnimatedStyle(() => {
    const progress = motion.progress.get();
    const origin = motion.origin.get();
    if (!origin) return { opacity: 0, transform: [] };
    const away = 1 - progress;
    const x = origin.x + origin.width / 2 - screen.width / 2;
    const y = origin.y + origin.height / 2 - screen.height / 2;
    return {
      opacity: Math.max(1 - progress / BADGE_GONE, 0),
      transform: [
        { translateX: x * away + motion.x.get() + motion.dragX.get() },
        { translateY: y * away + motion.y.get() + motion.dragY.get() },
      ],
    };
  });
  return (
    <View
      pointerEvents="none"
      className="absolute items-center justify-center"
      style={{ width: screen.width, height: screen.height }}
    >
      <Animated.View
        className="size-12 items-center justify-center rounded-full bg-black/60"
        style={style}
      >
        <SymbolView name="play" size={28} tintColor="#ffffff" type="monochrome" />
      </Animated.View>
    </View>
  );
}

function VideoPage(props: {
  readonly page: ViewerPageProps;
  readonly thumbnailKey: string;
  readonly video: LoadedVideo;
  readonly landed: boolean;
  /** Why there is nothing to play. */
  readonly unavailable: string | null;
}) {
  const gt = useGT();
  const { page, video } = props;
  const { index, motion, twin, onReady } = page;
  const [known] = useState<Size | null>(() => {
    const thumbnail = cachedVideoThumbnail(props.thumbnailKey);
    return thumbnail ? { width: thumbnail.width, height: thumbnail.height } : null;
  });
  const size = twin ?? known;
  const [started, setStarted] = useState(false);
  const shown = started || twin !== null;
  const appeared = useSharedValue(0);
  const failed = props.unavailable !== null || video.failed;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the flight starts once the poster or the first frame is drawn, which React commits first
  useEffect(() => {
    if (failed || shown) onReady(index, size);
  }, [failed, index, onReady, shown, size]);
  // It goes back as the poster it left as, whatever it plays by then. The poster fades over the
  // video, because Android wipes what is under a video that fades itself.
  const coverStyle = useAnimatedStyle(() => {
    const back = twin && motion.leaving.get() ? (1 - motion.progress.get()) * POSTER_BACK : 0;
    return { opacity: Math.min(Math.max(1 - appeared.get(), back), 1) };
  });
  return (
    <>
      <ViewerFrame
        page={{ ...page, twin: null }}
        size={size}
        drawn={!failed}
        shown={shown && !(props.landed && video.loading)}
        missing={
          failed ? (
            <View className="items-center gap-4 px-8">
              <AppText className="text-center text-base text-white/70">
                {props.unavailable ?? gt`Video unavailable`}
              </AppText>
              {props.unavailable === null ? (
                <PressScale
                  accessibilityRole="button"
                  accessibilityLabel={gt`Retry video`}
                  onPress={video.retry}
                  contentClassName="min-h-12 items-center justify-center rounded-full bg-white/15 px-6"
                >
                  <AppText className="font-t3-medium text-base text-white">
                    <T>Retry</T>
                  </AppText>
                </PressScale>
              ) : null}
            </View>
          ) : undefined
        }
      >
        {/* Without its own controls the player still takes touches, and with them the next tap. */}
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {props.landed ? (
            <VideoView
              player={video.player}
              style={StyleSheet.absoluteFill}
              surfaceType="textureView"
              nativeControls={false}
              contentFit={size ? "cover" : "contain"}
              fullscreenOptions={{ enable: false }}
              allowsPictureInPicture={false}
              onFirstFrameRender={() => {
                setStarted(true);
                appeared.set(
                  withTiming(1, { duration: MOBILE_MOTION.adjust, easing: MOBILE_EASING.enter }),
                );
              }}
            />
          ) : null}
        </View>
        <Animated.View
          pointerEvents="none"
          className={twin ? undefined : "bg-black"}
          style={[StyleSheet.absoluteFill, coverStyle]}
        >
          {twin ? <PictureTwin picture={twin.id} style={StyleSheet.absoluteFill} /> : null}
        </Animated.View>
      </ViewerFrame>
      {twin ? <PosterBadge page={page} /> : null}
    </>
  );
}

/**
 * A video over the whole screen. It opens, zooms, pans and closes like a picture; a drag to the
 * side moves it through time, and a tap shows or hides its controls.
 */
export function VideoViewer(props: {
  readonly name: string;
  readonly thumbnailKey: string;
  readonly uri: string | null;
  readonly resolvePlaybackUri?: (() => Promise<string | null>) | undefined;
  readonly unavailable?: string | null;
  readonly sourceIdentifier?: string | undefined;
  readonly actionsSource: MediaActionsSource | undefined;
  readonly onAttachFile?: AttachPreviewFile | undefined;
  readonly onPlaybackStart?: (() => void) | undefined;
  readonly onRequestClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  usePreviewPresentation(props.thumbnailKey, props.onRequestClose);
  const media = useMediaActions(props.actionsSource, props.onRequestClose, {
    keepSavingAfterClose: true,
    onAttachFile: props.onAttachFile,
  });
  // A player that starts takes the frames of the flight, so the poster flies alone.
  const [landed, setLanded] = useState(false);
  const [stopped, setStopped] = useState(false);
  const video = useLoadedVideo({
    uri: landed ? props.uri : null,
    resolvePlaybackUri: props.resolvePlaybackUri,
    paused: media.sharing,
    visible: true,
    starts: !stopped,
    onPlaybackStart: props.onPlaybackStart,
  });
  const { player, playback } = video;
  const clock = useVideoClock(player);
  const { position, duration, grab, jump, release } = clock;
  // It starts by itself, so the button says so until the player does or a tap stops it first.
  const requested = useEvent(player, "playbackRequestedChange");
  const playing = !video.failed && (requested?.isPlaybackRequested ?? !stopped);
  const [speed, setSpeed] = useState(1);
  const [muted, setMute] = useState(false);
  const [touches, setTouches] = useState(0);
  const touch = () => setTouches((count) => count + 1);
  const slideFrom = useSharedValue(0);
  return (
    <MediaViewer
      items={[{ name: props.name, sourceIdentifier: props.sourceIdentifier }]}
      initialIndex={0}
      slide={{
        start: () => {
          "worklet";
          slideFrom.set(position.get());
          grab();
        },
        move: (by) => {
          "worklet";
          jump(slideFrom.get() + by * Math.min(duration.get(), SLIDE_SECONDS));
        },
        end: release,
      }}
      restKey={playing && !clock.scrubbing ? String(touches) : null}
      onLanded={() => setLanded(true)}
      onLeave={playback.pause}
      onRequestClose={props.onRequestClose}
      renderPage={(page) => (
        <VideoPage
          page={page}
          thumbnailKey={props.thumbnailKey}
          video={video}
          landed={landed}
          unavailable={props.unavailable ?? null}
        />
      )}
      renderHeader={(_index, close) => (
        <View className="bg-black/85" style={{ paddingTop: insets.top }}>
          <MediaPreviewHeader
            title={props.name}
            media={media}
            showsSave
            closeAccessibilityLabel={gt`Close video`}
            onClose={close}
          />
        </View>
      )}
      footer={
        video.failed || props.unavailable ? undefined : (
          <VideoControls
            clock={clock}
            playing={playing}
            muted={muted}
            speed={speed}
            bottomInset={insets.bottom}
            onPlayPause={() => {
              touch();
              setStopped(playing);
              if (playing) playback.pause();
              else {
                if (clock.ended) clock.restart();
                void playback.play();
              }
            }}
            onMute={() => {
              touch();
              setMute(!muted);
              setMuted(player, !muted);
            }}
            onSpeed={(next) => {
              touch();
              setSpeed(next);
              setRate(player, next);
            }}
          />
        )
      }
    />
  );
}
