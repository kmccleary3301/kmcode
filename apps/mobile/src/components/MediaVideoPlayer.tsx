import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useId, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { AppActivityIndicator } from "./ui/AppActivityIndicator";
import { AppText } from "./ui/AppText";
import { SymbolView } from "./ui/AppSymbol";
import { PresentationSource } from "./ui/NativePresentation";
import { StartedVideo, STARTS_IN_PLACE } from "./StartedVideo";
import { VideoThumbnailImage } from "./VideoThumbnailImage";
import { useMediaActions } from "../state/mediaActions";
import { rememberImageSize, seenImageSize } from "../features/threads/markdownImageSize";
import { fitVideoFrame } from "../lib/videoFrameFit";
import { mediaTime, useMediaPreview } from "../lib/useMediaPreview";
import { cn } from "../lib/cn";
import { useShownValue } from "../lib/useShownValue";
import { type MediaActionsSource } from "../lib/mediaActionsSource";
import { MediaActionsMenu } from "./MediaActionsMenu";

/** An inline video takes its own shape within this, as an inline image does. */
const INLINE_MAX_SIDE = 480;
const UNKNOWN_RATIO = 16 / 9;
const COMPACT_FRAME_HEIGHT = 120;

interface VideoSize {
  readonly width: number;
  readonly height: number;
}

interface MediaVideoPlayerProps {
  readonly uri: string | null;
  readonly resolvePlaybackUri?: () => Promise<string | null>;
  readonly name: string;
  readonly thumbnailKey: string;
  readonly thumbnailVisible?: boolean;
  readonly visible?: boolean;
  readonly unavailable?: boolean;
  readonly unavailableDetail?: string | undefined;
  /** Fill the parent and fit the video in it instead of standing inline. */
  readonly fitToVideo?: boolean;
  /** Covers exactly this much, with no name over it. */
  readonly frame?: VideoSize | undefined;
  readonly onSize?: ((size: VideoSize) => void) | undefined;
  readonly onPlaybackStart?: () => void;
  /** Follows a player that opens over the page. */
  readonly onOpenChange?: (open: boolean) => void;
  readonly actionsSource?: MediaActionsSource;
  readonly hideMoreActions?: boolean;
  readonly borderRadius?: number;
}

function VideoActionBar(props: {
  readonly media: ReturnType<typeof useMediaActions>;
  readonly hideMoreActions?: boolean;
  readonly align?: "start" | "end";
  readonly maxWidth?: number;
}) {
  const gt = useGT();
  const { media } = props;
  const saveToLibrary = media.actions.find(({ id }) => id === "save-to-library");
  const shareAction = media.actions.find(({ id }) => id === "save");
  const hasMoreActions =
    !props.hideMoreActions &&
    media.actions.some(({ id }) => id !== "save-to-library" && id !== "save");
  if (!saveToLibrary && !shareAction && !hasMoreActions) return null;

  const savedAccessibilityLabel =
    Platform.OS === "ios"
      ? gt`Saved to Photos`
      : gt({ context: "confirmation after saving media" })`Saved`;

  return (
    <View
      className={
        props.align === "end"
          ? "mt-1 flex-row items-center justify-end"
          : "mt-1 flex-row items-center justify-start"
      }
      style={{ width: "100%", maxWidth: props.maxWidth ?? INLINE_MAX_SIDE }}
    >
      {saveToLibrary ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={media.saved ? savedAccessibilityLabel : saveToLibrary.title}
          accessibilityState={{
            disabled: Boolean(saveToLibrary.disabled),
            busy: media.saving,
          }}
          disabled={saveToLibrary.disabled}
          onPress={saveToLibrary.run}
          className="mr-1 min-h-[44px] justify-center active:opacity-70 android:min-h-[48px]"
        >
          <View className="flex-row items-center gap-1.5 rounded-full bg-secondary px-3 py-1.5">
            {media.saving ? (
              <AppActivityIndicator size="small" colorClassName="accent-secondary-foreground" />
            ) : (
              <SymbolView
                name={media.saved ? "checkmark" : "tray.and.arrow.down"}
                size={14}
                tintColorClassName={
                  saveToLibrary.disabled ? "accent-foreground-muted" : "accent-secondary-foreground"
                }
              />
            )}
            <AppText
              numberOfLines={1}
              className={
                saveToLibrary.disabled
                  ? "font-t3-medium text-xs text-foreground-muted"
                  : "font-t3-medium text-xs text-secondary-foreground"
              }
            >
              {media.saving
                ? gt`Saving…`
                : media.saved
                  ? gt({ context: "confirmation after saving media" })`Saved`
                  : gt({ context: "verb, saves video to device library" })`Save`}
            </AppText>
          </View>
        </Pressable>
      ) : shareAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shareAction.title}
          accessibilityState={{
            disabled: Boolean(shareAction.disabled),
            busy: media.sharing,
          }}
          disabled={shareAction.disabled}
          onPress={shareAction.run}
          className="mr-1 min-h-[44px] justify-center active:opacity-70 android:min-h-[48px]"
        >
          <View className="flex-row items-center gap-1.5 rounded-full bg-secondary px-3 py-1.5">
            {media.sharing ? (
              <AppActivityIndicator size="small" colorClassName="accent-secondary-foreground" />
            ) : (
              <SymbolView
                name="square.and.arrow.up"
                size={14}
                tintColorClassName={
                  shareAction.disabled ? "accent-foreground-muted" : "accent-secondary-foreground"
                }
              />
            )}
            <AppText
              numberOfLines={1}
              className={
                shareAction.disabled
                  ? "font-t3-medium text-xs text-foreground-muted"
                  : "font-t3-medium text-xs text-secondary-foreground"
              }
            >
              {shareAction.title}
            </AppText>
          </View>
        </Pressable>
      ) : null}
      {saveToLibrary && shareAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shareAction.title}
          accessibilityState={{
            disabled: Boolean(shareAction.disabled),
            busy: media.sharing,
          }}
          disabled={shareAction.disabled}
          onPress={shareAction.run}
          className="size-[44px] items-center justify-center active:opacity-60 android:size-[48px]"
        >
          {media.sharing ? (
            <AppActivityIndicator size="small" colorClassName="accent-foreground-muted" />
          ) : (
            <SymbolView
              name="square.and.arrow.up"
              size={16}
              tintColorClassName={
                shareAction.disabled ? "accent-icon-subtle" : "accent-foreground-muted"
              }
            />
          )}
        </Pressable>
      ) : null}
      {hasMoreActions ? (
        <MediaActionsMenu media={media} openOnLongPress={false}>
          <View
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt`Media actions`}
            className="size-[44px] items-center justify-center active:opacity-60 android:size-[48px]"
          >
            <SymbolView name="ellipsis" size={16} tintColorClassName="accent-foreground-muted" />
          </View>
        </MediaActionsMenu>
      ) : null}
    </View>
  );
}

function MediaVideoPlayerContent(props: MediaVideoPlayerProps) {
  const gt = useGT();
  const mediaActions = useMediaActions(props.actionsSource);
  const isFocused = useIsFocused();
  const sourceIdentifier = useId();
  const [started, setStarted] = useState(false);
  const unavailableText = props.unavailableDetail
    ? gt`Video unavailable. ${{ detail: props.unavailableDetail }}`
    : gt`Video unavailable`;
  // Known from the start once seen, so the page does not move when it opens again.
  const [videoSize, setVideoSize] = useState(() => seenImageSize(props.thumbnailKey));
  const [bounds, setBounds] = useState<VideoSize | null>(null);
  const thumbnailSource =
    isFocused &&
    props.thumbnailVisible !== false &&
    !props.unavailable &&
    !(started && STARTS_IN_PLACE)
      ? props.uri
      : null;
  const preview = useShownValue(
    props.thumbnailKey,
    useMediaPreview(props.resolvePlaybackUri ? thumbnailSource : null, "video"),
  );
  const ratio = videoSize ? videoSize.width / videoSize.height : UNKNOWN_RATIO;
  const frameStyle = props.frame ??
    (props.fitToVideo && videoSize && bounds
      ? fitVideoFrame(videoSize, bounds, INLINE_MAX_SIDE)
      : null) ?? {
      width: "100%" as const,
      maxWidth: Math.min(INLINE_MAX_SIDE, INLINE_MAX_SIDE * ratio),
      aspectRatio: ratio,
    };
  const compact = props.frame !== undefined && props.frame.height < COMPACT_FRAME_HEIGHT;

  const poster = (
    <MediaActionsMenu media={mediaActions} style={{ flex: 1 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          props.unavailable ? `${props.name}. ${unavailableText}` : gt`Play ${{ name: props.name }}`
        }
        accessibilityValue={
          preview && preview.duration > 0 ? { text: mediaTime(preview.duration) } : undefined
        }
        accessibilityHint={
          mediaActions.actions.length > 0 ? gt`Touch and hold for media actions` : undefined
        }
        accessibilityState={{ disabled: props.uri === null || props.unavailable === true }}
        // Stays pressable so the long-press menu still opens on a failed or unsigned tile.
        onPress={() => {
          if (props.uri !== null && !props.unavailable) {
            props.onPlaybackStart?.();
            setStarted(true);
            if (!STARTS_IN_PLACE) props.onOpenChange?.(true);
          }
        }}
        className="flex-1 items-center justify-center px-4 active:opacity-80"
      >
        {!props.unavailable ? (
          <VideoThumbnailImage
            cacheKey={props.thumbnailKey}
            source={thumbnailSource}
            poster={preview?.poster}
            onSize={(size) => {
              if (size.width <= 0 || size.height <= 0) return;
              rememberImageSize(props.thumbnailKey, size);
              setVideoSize(size);
              props.onSize?.(size);
            }}
            contentFit={props.fitToVideo ? "contain" : "cover"}
          />
        ) : null}
        {props.unavailable ? (
          <AppText className="text-center text-sm text-foreground-muted">{unavailableText}</AppText>
        ) : props.uri === null ? (
          <AppActivityIndicator accessibilityLabel={gt`Loading video`} />
        ) : (
          <View
            className={cn(
              "items-center justify-center rounded-full border border-white/30 bg-black/60 pl-0.5",
              compact ? "size-9" : "size-12",
            )}
          >
            <SymbolView
              name="play.fill"
              size={compact ? 16 : 22}
              tintColor="#ffffff"
              type="monochrome"
            />
          </View>
        )}
        {props.uri !== null && !props.unavailable ? (
          <View
            className={cn(
              "absolute flex-row items-center gap-2",
              compact ? "inset-x-1 bottom-1" : "inset-x-2 bottom-2",
              props.frame ? "justify-end" : "justify-between",
            )}
          >
            {props.frame ? null : (
              <AppText
                className="min-w-0 shrink overflow-hidden rounded-md bg-black/60 px-2 py-1 text-xs text-white"
                numberOfLines={1}
              >
                {props.name}
              </AppText>
            )}
            {preview && preview.duration > 0 ? (
              <AppText
                numberOfLines={1}
                adjustsFontSizeToFit
                className="shrink-0 overflow-hidden rounded-md bg-black/70 px-2 py-1 font-t3-medium text-xs tabular-nums text-white"
              >
                {mediaTime(preview.duration)}
              </AppText>
            ) : null}
          </View>
        ) : null}
      </Pressable>
    </MediaActionsMenu>
  );
  const startedVideo = started ? (
    <StartedVideo
      name={props.name}
      thumbnailKey={props.thumbnailKey}
      uri={props.uri}
      resolvePlaybackUri={props.resolvePlaybackUri}
      sourceIdentifier={sourceIdentifier}
      actionsSource={props.actionsSource}
      paused={mediaActions.sharing}
      visible={props.visible ?? true}
      onPlaybackStart={props.onPlaybackStart}
      onClose={() => {
        setStarted(false);
        props.onOpenChange?.(false);
      }}
    />
  ) : null;
  const frame = (
    <View
      collapsable={false}
      className={cn(
        "overflow-hidden rounded-[10px]",
        started && STARTS_IN_PLACE ? "bg-black" : "bg-md-code-bg",
      )}
      style={[
        frameStyle,
        props.borderRadius === undefined ? null : { borderRadius: props.borderRadius },
      ]}
    >
      {!STARTS_IN_PLACE ? (
        <>
          <PresentationSource identifier={sourceIdentifier} style={{ flex: 1 }}>
            {poster}
          </PresentationSource>
          {startedVideo}
        </>
      ) : started ? (
        startedVideo
      ) : (
        poster
      )}
    </View>
  );
  // A player over the page has these in its header, so the poster stands alone like a picture.
  const showActionBar =
    mediaActions.actions.length > 0 && (STARTS_IN_PLACE || props.fitToVideo === true);
  const actionBar = showActionBar ? (
    <VideoActionBar
      media={mediaActions}
      hideMoreActions={props.hideMoreActions}
      align={props.fitToVideo ? "end" : "start"}
    />
  ) : null;
  if (!props.fitToVideo) {
    return actionBar ? (
      <View style={{ width: "100%", maxWidth: INLINE_MAX_SIDE }}>
        {frame}
        {actionBar}
      </View>
    ) : (
      frame
    );
  }
  return (
    <View className="flex-1 items-center justify-center self-stretch">
      <View
        className="w-full flex-1 items-center justify-center"
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setBounds({ width, height });
        }}
      >
        {frame}
      </View>
      {actionBar}
    </View>
  );
}

export function MediaVideoPlayer(props: MediaVideoPlayerProps) {
  return <MediaVideoPlayerContent key={props.thumbnailKey} {...props} />;
}
