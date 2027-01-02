import {
  GALLERY_TILES,
  galleryRatios,
  layoutGallery,
  openedFiles,
} from "@t3tools/client-runtime/media-gallery";
import type { OpenedMedia } from "@t3tools/client-runtime/work-log/presentation";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { openedMediaStep } from "@t3tools/client-runtime/work-log/tool-step";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { fileDisplayName } from "@t3tools/shared/path";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useContext, useEffect, useState } from "react";
import { Pressable, StyleSheet, View, type ColorValue } from "react-native";
import Animated, {
  FadeIn,
  ReduceMotion,
  withTiming,
  type LayoutAnimation,
  type LayoutAnimationsValues,
} from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { FilePreviewGallery } from "../../components/ui/FilePreviewGallery";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { MotionSwap, STEP_SLIDE, useMobileMotion } from "../../components/ui/Motion";
import { cn } from "../../lib/cn";
import { MOBILE_EASING } from "../../lib/easing";
import { MOBILE_MOTION } from "../../lib/designTokens";
import type { deriveThreadWorkLogSizing } from "../../lib/layout";
import { mediaVideoThumbnailKey } from "../../lib/videoPreviewSource";
import { useAssetImageSizes } from "../../state/assets";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { AgentStepIcon } from "./AgentStepIcon";
import { seenImageSize } from "./markdownImageSize";
import { openedImage, type openedMediaPreview } from "./openedMediaPreview";
import { ThreadInlineFilePreview } from "./ThreadInlineFilePreview";
import { imageShapeKey } from "./ThreadMarkdownImage";
import { ThreadMarkdownVideo } from "./ThreadMarkdownVideo";
import type { ViewedImageRenderer } from "./thread-work-log";
import { STEP_RAIL_INSET, StepRail, WorkLogBlock, WorkLogIconSlot } from "./work-log-layout";
import { WorkspaceMutationIdContext } from "./workspaceMutationIdContext";

const LISTED_SOUNDS = 8;
/** How long a file that joins waits for its shape before a placeholder stands in for it. */
const IMAGE_WAIT_MS = 500;
/** A video tells its shape with its first picture. */
const VIDEO_WAIT_MS = 2_000;
const NEXT_FRAME = { width: 160, height: 90 };
const GLIDE_MS = 320;
const GLIDE_EASING = MOBILE_EASING.move;
// Once the tiles that make room are mostly out of its way.
const TILE_IN = FadeIn.duration(MOBILE_MOTION.enter)
  .delay(GLIDE_MS * 0.4)
  .easing(MOBILE_EASING.appear)
  .reduceMotion(ReduceMotion.Never);

/** Galleries the reader opened in full. Rows unmount as they scroll away. */
const openedInFull = new Set<string>();

type RowSizing = ReturnType<typeof deriveThreadWorkLogSizing>;

export interface ThreadOpenedMediaProps {
  readonly entry: Extract<ThreadFeedEntry, { type: "opened-media" }>;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workspaceRoot: string | null | undefined;
  readonly contentWidth: number;
  readonly rowSizing: RowSizing;
  readonly iconSubtleColor: ColorValue;
  readonly renderImage: ViewedImageRenderer;
  readonly resolvePreview: (file: OpenedMedia) => ReturnType<typeof openedMediaPreview>;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPlaybackStart: () => void;
}

/** Files of one kind that an agent opened in a row, in place of a line for each. */
export function ThreadOpenedMedia(props: ThreadOpenedMediaProps) {
  const { entry, rowSizing } = props;
  const { minimal } = rowSizing;
  const width = props.contentWidth - (minimal ? STEP_RAIL_INSET : 0);
  return (
    <WorkLogBlock continues={entry.continuesWorkLog}>
      <OpenedMediaTitle
        media={entry.media}
        rowSizing={rowSizing}
        iconSubtleColor={props.iconSubtleColor}
      />
      <StepRail enabled={minimal}>
        <View className="pt-1 pb-2">
          {entry.media[0]!.kind === "audio" ? (
            <SoundList {...props} />
          ) : (
            <MediaGallery {...props} width={width} />
          )}
        </View>
      </StepRail>
    </WorkLogBlock>
  );
}

function OpenedMediaTitle(props: {
  readonly media: ReadonlyArray<OpenedMedia>;
  readonly rowSizing: RowSizing;
  readonly iconSubtleColor: ColorValue;
}) {
  const m = useMessages();
  const { reduced } = useMobileMotion();
  const { transcriptStyle } = useAppearancePreferences();
  const { minimal, large, stack, estimatedRowHeight } = props.rowSizing;
  const { kind } = props.media[0]!;
  const { verb, object } = openedMediaStep(props.media, m);
  const working = minimal && !reduced && props.media.some(({ pending }) => pending);
  if (transcriptStyle === "terminal") {
    return (
      <View className="justify-center px-0.5" style={{ minHeight: estimatedRowHeight }}>
        <Text numberOfLines={1} className="font-mono text-xs text-foreground-muted">
          {`${verb} ${object}`}
        </Text>
      </View>
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={`${verb} ${object}`}
      className={cn("flex-row items-center", minimal ? "gap-[8px]" : "gap-1.5 px-0.5")}
      style={{ minHeight: estimatedRowHeight }}
    >
      <WorkLogIconSlot minimal={minimal}>
        <MotionSwap icon value={working ? "working" : kind} className="items-center justify-center">
          {(shown) =>
            shown === "working" ? (
              <SymbolView name="agent.working" size={16} tintColorClassName="accent-primary-text" />
            ) : (
              <AgentStepIcon glyph={kind} size={16} color={props.iconSubtleColor} />
            )
          }
        </MotionSwap>
      </WorkLogIconSlot>
      <View
        className={
          stack ? "min-w-0 flex-1 gap-1" : "min-w-0 flex-1 flex-row items-baseline gap-1.5"
        }
      >
        <MotionSwap value={verb} style={styles.verb}>
          {(text) => (
            <Text
              numberOfLines={1}
              className={cn("text-sm", minimal ? "text-step" : "text-foreground-muted")}
            >
              {text}
            </Text>
          )}
        </MotionSwap>
        <Animated.View
          layout={reduced || stack ? undefined : STEP_SLIDE}
          className="min-w-0 shrink"
        >
          <MotionSwap value={object}>
            {(text) => (
              <Text
                numberOfLines={large ? 2 : 1}
                ellipsizeMode={props.media.length === 1 ? "middle" : "tail"}
                className={cn("text-sm", minimal ? "text-step-detail" : "text-foreground-muted")}
              >
                {text}
              </Text>
            )}
          </MotionSwap>
        </Animated.View>
      </View>
    </View>
  );
}

/** The files a row shows before the reader asks for all. */
function useShownFiles(id: string, files: ReadonlyArray<OpenedMedia>, limit: number) {
  const [full, setFull] = useState(() => openedInFull.has(id));
  const shown = full ? files : files.slice(0, limit);
  return {
    shown,
    rest: files.length - shown.length,
    showAll: () => {
      openedInFull.add(id);
      setFull(true);
    },
  };
}

/**
 * How many files have a place. One that joins gets its place once its shape is known, so the
 * others make room for it once, and not while they still make room for the one before.
 */
function usePlacedCount(known: ReadonlyArray<number | null>, waits: boolean, longest: number) {
  const total = known.length;
  const [placed, setPlaced] = useState(0);
  // How many of them have come to rest. The first ones have nothing to push aside.
  const [rested, setRested] = useState(0);
  const gliding = waits && placed !== rested;
  let count = Math.min(placed, total);
  while (!gliding && count < total && (!waits || known[count] !== null)) count += 1;
  if (count !== placed) {
    setPlaced(count);
    if (placed === 0) setRested(count);
  }
  const waiting = !gliding && count < total;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a file whose shape stays unknown gets its place when this timer runs out
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setPlaced(total), longest);
    return () => clearTimeout(timer);
  }, [waiting, total, longest]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the tiles are at rest once this timer runs out
  useEffect(() => {
    if (placed === rested) return;
    const timer = setTimeout(() => setRested(placed), GLIDE_MS);
    return () => clearTimeout(timer);
  }, [placed, rested]);
  return count;
}

/**
 * A tile that makes room for others slides there as a picture of itself. Its content has its final
 * size from the first frame, so an image loads once for the new size and not once a frame.
 */
function glide(values: LayoutAnimationsValues): LayoutAnimation {
  "worklet";
  const timing = {
    duration: GLIDE_MS,
    easing: GLIDE_EASING,
    reduceMotion: ReduceMotion.Never,
  };
  const { targetWidth: width, targetHeight: height } = values;
  return {
    initialValues: {
      originX: values.currentOriginX + (values.currentWidth - width) / 2,
      originY: values.currentOriginY + (values.currentHeight - height) / 2,
      width,
      height,
      transform: [
        { scaleX: values.currentWidth / width },
        { scaleY: values.currentHeight / height },
      ],
    },
    animations: {
      originX: withTiming(values.targetOriginX, timing),
      originY: withTiming(values.targetOriginY, timing),
      width,
      height,
      transform: [{ scaleX: withTiming(1, timing) }, { scaleY: withTiming(1, timing) }],
    },
  };
}

function MediaGallery({
  entry,
  width,
  environmentId,
  threadId,
  workspaceRoot,
  ...props
}: ThreadOpenedMediaProps & { readonly width: number }) {
  const gt = useGT();
  const { reduced } = useMobileMotion();
  const workspaceMutationId = useContext(WorkspaceMutationIdContext);
  const { shown, rest, showAll } = useShownFiles(entry.id, openedFiles(entry.media), GALLERY_TILES);
  const [start] = useState(() => ({
    count: shown.length,
    live: entry.media.some(({ pending }) => pending),
  }));
  // A gallery that comes back into view is simply there. Only what the reader watched grow moves.
  const [moves, setMoves] = useState(start.live);
  if (!moves && shown.length !== start.count) setMoves(true);

  const files = entry.media.map((file) =>
    file.kind === "image"
      ? openedImage(file.path, { environmentId, threadId, workspaceRoot })
      : null,
  );
  const sizes = useAssetImageSizes(
    environmentId,
    shown.map((_, index) => files[index]?.resource ?? null),
    workspaceMutationId,
  );
  const previews = shown.map((file) => (file.kind === "image" ? null : props.resolvePreview(file)));
  const [loaded, setLoaded] = useState<ReadonlyMap<string, number>>(new Map());
  const known = shown.map((file, index) => {
    const resource = files[index]?.resource;
    const preview = previews[index];
    const size =
      sizes[index] ??
      file.dimensions ??
      (resource
        ? seenImageSize(imageShapeKey(resource))
        : preview?.kind === "video"
          ? seenImageSize(mediaVideoThumbnailKey(preview.source))
          : null);
    return size && size.width > 0 && size.height > 0
      ? size.width / size.height
      : (loaded.get(file.path) ?? null);
  });
  const learn = (path: string, size: { readonly width: number; readonly height: number }) => {
    if (size.width > 0 && size.height > 0 && !loaded.has(path))
      setLoaded(new Map([...loaded, [path, size.width / size.height]]));
  };
  const placed = usePlacedCount(
    known,
    moves && !reduced,
    entry.media[0]!.kind === "video" ? VIDEO_WAIT_MS : IMAGE_WAIT_MS,
  );
  const next = previews[placed];
  const { boxes, height } = layoutGallery(width, galleryRatios(known.slice(0, placed)));
  const images = files.flatMap((image, index) =>
    image && !entry.media[index]!.pending
      ? {
          kind: "image" as const,
          name: fileDisplayName(entry.media[index]!.path),
          environmentId,
          resource: image.resource,
          actionsSource: image.actionsSource,
        }
      : [],
  );

  return (
    <FilePreviewGallery value={images}>
      <View style={{ height }}>
        {boxes.map((box, index) => {
          const file = shown[index]!;
          const preview = previews[index];
          const frame = { width: box.width, height: box.height };
          const counts = rest > 0 && index === shown.length - 1;
          return (
            <Animated.View
              key={file.path}
              entering={moves && !reduced ? TILE_IN : undefined}
              layout={reduced ? undefined : glide}
              style={[styles.tile, box]}
            >
              {preview?.kind === "video" ? (
                <ThreadMarkdownVideo
                  source={preview.source}
                  frame={frame}
                  onSize={(size) => learn(file.path, size)}
                  onPlaybackStart={props.onPlaybackStart}
                />
              ) : files[index] ? (
                props.renderImage(file.path, file.dimensions, width, {
                  ...frame,
                  onSize: (size) => learn(file.path, size),
                })
              ) : (
                <UnavailableFile name={fileDisplayName(file.path)} style={frame} />
              )}
              {counts ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`${plural({ count: rest + 1 }, { one: part`Show ${{ count: rest + 1 }} more`, other: part`Show ${{ count: rest + 1 }} more` })}`}
                  onPress={showAll}
                  className="items-center justify-center rounded-[10px] bg-black/60 active:bg-black/50"
                  style={StyleSheet.absoluteFill}
                >
                  <Text className="font-t3-medium text-sm tabular-nums text-white">
                    {`+${rest + 1}`}
                  </Text>
                </Pressable>
              ) : null}
            </Animated.View>
          );
        })}
        {next?.kind === "video" ? (
          // Loads its first picture out of sight, so that it takes its place in its own shape.
          <View
            key={`next:${shown[placed]!.path}`}
            pointerEvents="none"
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
            style={styles.next}
          >
            <ThreadMarkdownVideo
              source={next.source}
              frame={NEXT_FRAME}
              onSize={(size) => learn(shown[placed]!.path, size)}
            />
          </View>
        ) : null}
      </View>
    </FilePreviewGallery>
  );
}

function SoundList({ entry, ...props }: ThreadOpenedMediaProps) {
  const gt = useGT();
  const { shown, rest, showAll } = useShownFiles(entry.id, entry.media, LISTED_SOUNDS);
  return (
    <View className="gap-2">
      {shown.map((file) => {
        const preview = file.pending ? null : props.resolvePreview(file);
        if (preview?.kind === "audio")
          return (
            <ThreadInlineFilePreview
              key={file.path}
              source={preview.source}
              onOpen={() => props.onPressPreview(preview.source)}
              onPlaybackStart={props.onPlaybackStart}
            />
          );
        return file.pending ? null : (
          <UnavailableFile key={file.path} name={fileDisplayName(file.path)} />
        );
      })}
      {rest > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={showAll}
          className="min-h-[44px] justify-center active:opacity-60"
        >
          <Text className="text-sm text-foreground-muted">
            {gt`${plural({ count: rest }, { one: part`Show ${{ count: rest }} more`, other: part`Show ${{ count: rest }} more` })}`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function UnavailableFile(props: {
  readonly name: string;
  readonly style?: { readonly width: number; readonly height: number };
}) {
  return (
    <View
      accessible
      accessibilityLabel={props.name}
      className="items-center justify-center overflow-hidden rounded-[10px] border border-border-subtle bg-md-code-bg px-2 py-3"
      style={props.style}
    >
      <Text numberOfLines={2} className="text-center text-xs text-foreground-muted">
        <T>File unavailable</T>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  verb: { flexShrink: 0 },
  tile: { position: "absolute" },
  next: { position: "absolute", opacity: 0 },
});
