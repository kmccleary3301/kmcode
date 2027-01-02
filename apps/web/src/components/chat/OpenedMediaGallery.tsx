import {
  openedMediaNames,
  resolveViewedImageAsset,
  type OpenedMedia,
  type ViewedImageAsset,
} from "@t3tools/client-runtime/work-log/presentation";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { fileDisplayName } from "@t3tools/shared/path";
import type { ToolMediaKind } from "@t3tools/shared/toolMedia";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useAssetImageRatios, useAssetUrls, useAssetUrlState } from "~/assets/assetUrls";
import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import {
  ARRIVE_EASING,
  ARRIVE_MS,
  GLIDE_EASING,
  GLIDE_MS,
  MAX_ROW_DELAY_MS,
  ROW_STAGGER_MS,
  motionPreference,
  useChangedSinceMount,
  useSmoothHeight,
} from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";

import { useQuietThreadProjection } from "../../state/entities";
import { InlineAudioPreview } from "../files/InlineAudioPreview";
import { MediaVideoPlayer } from "../media/MediaVideoPlayer";
import { useVideoShapes } from "../media/useMediaPreview";
import { Button } from "../ui/button";
import { ShimmerLayers } from "../ui/shimmer";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { MEDIA_STEP_ICONS } from "./activityIcons";
import {
  ChatMarkdownAssetImage,
  ChatMarkdownImageFallback,
  ChatMarkdownMediaUnavailableLabel,
  assetMediaActionsSource,
} from "./ChatMarkdownMedia";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  GALLERY_TILES,
  GALLERY_TILE_CLASS_NAME,
  MOST_RATIO,
  galleryRatios,
  layoutGallery,
  type GalleryBox,
} from "./mediaGalleryLayout";
import { openedMediaSource } from "./openedMediaSource";
import { RollingText } from "./RollingText";
import { TimelineArrivalCtx } from "./timelineArrival";
import { TimelineRowCtx } from "./timelineRowContext";

/** File names a tooltip lists before it counts the rest. */
const TOOLTIP_NAMES = 20;
const LISTED_SOUNDS = 8;
/** How long a file that joins waits for its shape before a placeholder stands in for it. */
const SHAPE_WAIT_MS = 500;

interface GalleryFile extends OpenedMedia, Omit<ViewedImageAsset, "srcFragment"> {
  readonly srcFragment?: string;
}

export function OpenedMediaTimelineRow({
  row,
}: {
  row: Extract<MessagesTimelineRow, { kind: "opened-media" }>;
}) {
  const { threadRef, workspaceRoot } = use(TimelineRowCtx);
  // Only a video or a sound can be named after an upload.
  const plays = row.media.some(({ kind }) => kind !== "image");
  const items = useQuietThreadProjection(plays ? threadRef : null)?.projection.turnItems ?? [];
  const pictures: GalleryFile[] = [];
  const sounds: GalleryFile[] = [];
  const missing: OpenedMedia[] = [];
  for (const file of threadRef ? row.media : []) {
    const { threadId } = threadRef!;
    const source =
      file.kind === "image"
        ? resolveViewedImageAsset(file.path, { threadId, workspaceRoot })
        : openedMediaSource(file.kind, file.path, {
            threadId,
            workspaceRoot,
            items,
            ordinal: file.ordinal ?? Infinity,
          });
    if (!source) missing.push(file);
    else (file.kind === "audio" ? sounds : pictures).push({ ...file, ...source });
  }
  return (
    <>
      {row.titled ? <OpenedMediaTitle kind={row.media[0]!.kind} media={row.media} /> : null}
      {threadRef ? (
        <div className={cn("flex flex-col gap-2", row.titled ? "step-rail pt-1 pb-2" : "px-0.5")}>
          {pictures.length > 0 ? (
            <MediaGallery id={row.id} files={pictures} threadRef={threadRef} />
          ) : null}
          {sounds.length > 0 ? (
            <SoundList id={row.id} sounds={sounds} threadRef={threadRef} />
          ) : null}
          {missing.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {missing.map(({ kind, path }) => (
                <ChatMarkdownImageFallback key={path} kind={kind} alt={fileDisplayName(path)} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

const TITLE_VERBS: Record<ToolMediaKind, { readonly live: string; readonly done: string }> = {
  image: { live: msg("Viewing"), done: msg("Viewed") },
  video: { live: msg("Watching"), done: msg("Watched") },
  audio: { live: msg("Listening to"), done: msg("Listened to") },
};

function OpenedMediaTitle({
  kind,
  media,
}: {
  kind: ToolMediaKind;
  media: ReadonlyArray<OpenedMedia>;
}) {
  const gt = useGT();
  const m = useMessages();
  const Icon = MEDIA_STEP_ICONS[kind];
  const names = openedMediaNames(media);
  const count = media.length;
  const counted = {
    image: () =>
      gt`${plural({ count }, { one: part`${{ count }} image`, other: part`${{ count }} images` })}`,
    video: () =>
      gt`${plural({ count }, { one: part`${{ count }} video`, other: part`${{ count }} videos` })}`,
    audio: () =>
      gt`${plural({ count }, { one: part`${{ count }} sound clip`, other: part`${{ count }} sound clips` })}`,
  };
  const verb = m(TITLE_VERBS[kind][media.every(({ pending }) => pending) ? "live" : "done"]);
  // Most files open faster than this, and a run of them would only flicker.
  const live =
    useDelayedStatus("viewing", media.some(({ pending }) => pending) ? "live" : null) !== null;
  const fileNames = media.map(({ path }) => fileDisplayName(path));
  const tooltip = [
    ...fileNames.slice(0, TOOLTIP_NAMES),
    ...(count > TOOLTIP_NAMES ? [`+${count - TOOLTIP_NAMES}`] : []),
  ].join("\n");
  return (
    <div className="tool-io-pane assistant-trace borderless-step-row" data-t3-part="tool-output">
      <div className="tool-header">
        <div className="tool-header-disclosure tool-header-disclosure--static">
          <div className="tool-header-left flex min-w-0 items-start gap-2">
            <span
              aria-hidden="true"
              className="tool-status-gutter step-glyph mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground"
            >
              <Icon className="size-3.5" />
            </span>
            <div className="tool-heading min-w-0 flex-1">
              <div
                ref={live ? observeVisibleAnimation : undefined}
                className={cn(
                  "flex min-w-0 items-baseline gap-1.5 text-sm",
                  live && "live-tool-shine",
                )}
              >
                <ShimmerLayers active={live} underlay>
                  <span data-roll-line className="flex min-w-0 items-baseline gap-1.5">
                    <span className="shrink-0 font-sans font-medium text-foreground/90">
                      <RollingText text={verb} data-tool-verb />
                    </span>
                    <span data-tool-object className="flex min-w-0 overflow-hidden font-mono">
                      <SharedTooltipTrigger
                        render={<span className="flex min-w-0 overflow-hidden" />}
                        label={tooltip}
                        className="whitespace-pre-line"
                        disabled={names === fileNames.join(", ")}
                      >
                        <RollingText
                          className="min-w-0 truncate font-semibold text-foreground/90"
                          text={names ?? counted[kind]()}
                        />
                      </SharedTooltipTrigger>
                    </span>
                  </span>
                </ShimmerLayers>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The files a row shows before the reader asks for all, and whether joining ones should move. */
function useShownFiles(key: string, files: ReadonlyArray<GalleryFile>, limit: number) {
  const { instantText, workGroupViewState } = use(TimelineRowCtx);
  const arriving = use(TimelineArrivalCtx);
  const [arrived] = useState(arriving);
  const [open, setOpen] = useState(() => workGroupViewState.expandedEntries.has(key));
  const shown = open || files.length <= limit ? files : files.slice(0, limit);
  const joined = useChangedSinceMount(shown.length);
  return {
    shown,
    rest: files.length - shown.length,
    // A gallery that comes back into view is simply there. Only what the reader watched grow moves.
    moves: !instantText && (joined || arrived),
    showAll: () => {
      workGroupViewState.expandedEntries.add(key);
      setOpen(true);
    },
  };
}

/** Each file's width over height, or null until it is known. A pending image may not exist yet. */
function useKnownRatios(files: ReadonlyArray<GalleryFile>, threadRef: ScopedThreadRef) {
  const { environmentId } = threadRef;
  const images = files.filter(({ kind, pending }) => kind === "image" && !pending);
  const videos = files.filter(({ kind }) => kind === "video");
  const imageRatios = useAssetImageRatios(
    environmentId,
    images.map(({ resource }) => resource),
  );
  const videoUrls = useAssetUrls(
    environmentId,
    videos.map(({ resource }) => resource),
  );
  const videoShapes = useVideoShapes(videoUrls);
  // Kept while a renewed URL loads its preview again, or the tile would lose its shape.
  const [shapes, setShapes] = useState<ReadonlyMap<string, number>>(new Map());
  const fresh = videos.flatMap(({ path }, index) => {
    const shape = videoShapes[index] ?? null;
    return shape === null || shapes.get(path) === shape ? [] : [[path, shape] as const];
  });
  if (fresh.length > 0) setShapes(new Map([...shapes, ...fresh]));
  return files.map((file) =>
    file.kind === "image"
      ? (imageRatios[images.indexOf(file)] ?? null)
      : (shapes.get(file.path) ?? null),
  );
}

/**
 * How many files have a place. One that joins gets its place once its shape is known, so the
 * others make room for it once.
 */
function usePlacedCount(known: ReadonlyArray<number | null>, waits: boolean) {
  const total = known.length;
  const [placed, setPlaced] = useState(0);
  let count = Math.min(placed, total);
  while (count < total && (!waits || known[count] !== null)) count += 1;
  if (count !== placed) setPlaced(count);
  const waiting = count < total;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a file whose shape stays unknown gets its place when this timer runs out
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setPlaced(total), SHAPE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, total]);
  return count;
}

function MediaGallery({
  id,
  files,
  threadRef,
}: {
  id: string;
  files: ReadonlyArray<GalleryFile>;
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const { workspaceRoot, onImageExpand } = use(TimelineRowCtx);
  const { shown, rest, moves, showAll } = useShownFiles(`opened-media:${id}`, files, GALLERY_TILES);
  const known = useKnownRatios(shown, threadRef);
  const placed = shown.slice(0, usePlacedCount(known, moves));
  const ratios = galleryRatios(known.slice(0, placed.length));

  const galleryRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const { outerRef, contentRef } = useSmoothHeight<HTMLDivElement, HTMLDivElement>(!moves);
  const { boxes, height } = layoutGallery(width, ratios);
  useTileMotion(galleryRef, boxes, width, moves);

  const measure = (element: HTMLDivElement | null) => {
    galleryRef.current = element;
    contentRef.current = element;
    if (!element) return;
    setWidth(element.clientWidth);
    const stop = observeResize(element, () => setWidth(element.clientWidth));
    return () => {
      stop();
      galleryRef.current = null;
      contentRef.current = null;
    };
  };

  const openVideo = (path: string) => {
    const videos = files.filter(({ kind }) => kind === "video");
    onImageExpand({
      images: videos.map(({ alt, resource }) => ({
        src: null,
        name: alt,
        type: "video",
        actionsSource: assetMediaActionsSource({
          environmentId: threadRef.environmentId,
          resource,
          kind: "video",
          name: alt,
          src: null,
          workspaceRoot,
        }),
      })),
      index: videos.findIndex((video) => video.path === path),
    });
  };

  return (
    <div ref={outerRef} className="data-glide:overflow-y-clip">
      <div ref={measure} data-image-gallery className="relative" style={{ height }}>
        {width === 0
          ? null
          : placed.map((file, index) => {
              const counts = rest > 0 && index === shown.length - 1;
              return (
                <div
                  key={file.path}
                  data-gallery-tile={file.path}
                  className={GALLERY_TILE_CLASS_NAME}
                  style={boxes[index]}
                >
                  <div className="contents" inert={counts}>
                    {file.kind === "video" ? (
                      <GalleryVideo
                        file={file}
                        threadRef={threadRef}
                        workspaceRoot={workspaceRoot}
                        onOpen={() => openVideo(file.path)}
                      />
                    ) : (
                      <GalleryImage
                        file={file}
                        fits={known[index] !== null && ratios[index]! <= MOST_RATIO}
                        fades={moves}
                        threadRef={threadRef}
                        workspaceRoot={workspaceRoot}
                      />
                    )}
                  </div>
                  {counts ? (
                    <button
                      type="button"
                      aria-label={gt`Show ${{ count: rest + 1 }} more`}
                      className="absolute inset-0 z-1 flex cursor-pointer items-center justify-center rounded-[inherit] bg-black/60 transition-colors hover:bg-black/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                      onClick={showAll}
                    >
                      <RollingText
                        className="text-sm font-medium text-white tabular-nums"
                        text={`+${rest + 1}`}
                      />
                    </button>
                  ) : null}
                </div>
              );
            })}
      </div>
    </div>
  );
}

function GalleryImage(props: {
  file: GalleryFile;
  fits: boolean;
  fades: boolean;
  threadRef: ScopedThreadRef;
  workspaceRoot: string | undefined;
}) {
  const { file } = props;
  const { onImageExpand } = use(TimelineRowCtx);
  // Decided once: turning the fade on later would run it over an image that is on screen.
  const [fades] = useState(props.fades);
  return (
    <ChatMarkdownAssetImage
      environmentId={props.threadRef.environmentId}
      resource={file.resource}
      pending={file.pending}
      alt={file.alt}
      srcFragment={file.srcFragment ?? ""}
      workspaceRoot={props.workspaceRoot}
      framed={false}
      className={cn(
        "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        props.fits && "object-top",
        fades && "transition-opacity duration-300 ease-out starting:opacity-0",
      )}
      style={{
        width: "100%",
        height: "100%",
        maxWidth: "none",
        maxHeight: "none",
        objectFit: props.fits ? "cover" : "contain",
      }}
      onImageExpand={onImageExpand}
    />
  );
}

function GalleryVideo({
  file,
  threadRef: { environmentId },
  workspaceRoot,
  onOpen,
}: {
  file: GalleryFile;
  threadRef: ScopedThreadRef;
  workspaceRoot: string | undefined;
  onOpen: () => void;
}) {
  const { alt, resource } = file;
  const assetUrl = useAssetUrlState(environmentId, resource);
  if (assetUrl._tag === "Failure") {
    return (
      <span
        role="alert"
        className="flex size-full items-center justify-center p-2 text-center text-xs text-muted-foreground"
      >
        <ChatMarkdownMediaUnavailableLabel kind="video" alt={alt} />
      </span>
    );
  }
  const src = assetUrl._tag === "Success" ? assetUrl.url : null;
  return (
    <MediaVideoPlayer
      src={src}
      label={alt}
      onOpen={onOpen}
      className="block size-full"
      stateClassName="aspect-auto size-full rounded-none"
      actionsSource={assetMediaActionsSource({
        environmentId,
        resource,
        kind: "video",
        name: alt,
        src,
        workspaceRoot,
      })}
    />
  );
}

function SoundList({
  id,
  sounds,
  threadRef,
}: {
  id: string;
  sounds: ReadonlyArray<GalleryFile>;
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const { shown, rest, moves, showAll } = useShownFiles(
    `opened-sounds:${id}`,
    sounds,
    LISTED_SOUNDS,
  );
  const { outerRef, contentRef } = useSmoothHeight<HTMLDivElement, HTMLDivElement>(!moves);
  return (
    <div ref={outerRef} className="data-glide:overflow-y-clip">
      <div ref={contentRef} className="flex flex-wrap items-start gap-2">
        {shown.map(({ alt, path, resource }) => (
          <span
            key={path}
            className={cn(
              "inline-flex max-w-full",
              moves &&
                "transition-[opacity,scale] duration-300 ease-out starting:scale-96 starting:opacity-0 motion-reduce:starting:scale-100",
            )}
          >
            <InlineAudioPreview
              name={alt}
              environmentId={threadRef.environmentId}
              resource={resource}
            />
          </span>
        ))}
        {rest > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            className="self-center"
            onClick={showAll}
          >
            {gt`Show ${{ count: rest }} more`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

interface TileMotion {
  readonly animation: Animation;
  readonly from: GalleryBox;
}

interface PlacedTile {
  readonly box: GalleryBox;
  readonly motion?: TileMotion | undefined;
}

/** A slide this far along has nearly stopped, so a new target starts a new one. */
const SLIDE_SPENT = 0.8;

function mapBox(box: GalleryBox, map: (key: keyof GalleryBox) => number): GalleryBox {
  return { ...box, left: map("left"), top: map("top"), width: map("width"), height: map("height") };
}

/** From where the reader sees the tile now. A slide under way bends to the new place, or it would stop first. */
function slideTile(element: HTMLElement, { box, motion }: PlacedTile, to: GalleryBox): TileMotion {
  const progress = motion?.animation.effect?.getComputedTiming().progress ?? null;
  const seen =
    motion && progress !== null
      ? mapBox(box, (key) => motion.from[key] + (box[key] - motion.from[key]) * progress)
      : box;
  const bends = motion && progress !== null && progress < SLIDE_SPENT;
  const from = bends
    ? mapBox(to, (key) => (seen[key] - to[key] * progress) / (1 - progress))
    : seen;
  const x = from.left + from.width / 2 - (to.left + to.width / 2);
  const y = from.top + from.height / 2 - (to.top + to.height / 2);
  const scale = `scale(${from.width / to.width}, ${from.height / to.height})`;
  const keyframes = [{ transform: `translate(${x}px, ${y}px) ${scale}` }, { transform: "none" }];
  if (bends && motion.animation.effect instanceof KeyframeEffect) {
    motion.animation.effect.setKeyframes(keyframes);
    return { animation: motion.animation, from };
  }
  motion?.animation.cancel();
  return {
    animation: element.animate(keyframes, { duration: GLIDE_MS, easing: GLIDE_EASING }),
    from,
  };
}

/** Tiles that join come in where they will stay. Tiles that make room for them slide there. */
function useTileMotion(
  galleryRef: { readonly current: HTMLElement | null },
  boxes: ReadonlyArray<GalleryBox>,
  width: number,
  moves: boolean,
) {
  const placedRef = useRef({ width: 0, tiles: new Map<string, PlacedTile>() });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Moves tiles from where they were painted to where this commit laid them out, before the next paint.
  useLayoutEffect(() => {
    const gallery = galleryRef.current;
    if (!gallery || width === 0) return;
    const last = placedRef.current;
    const first = last.tiles.size === 0;
    const preference = moves && last.width === width ? motionPreference(gallery) : "off";
    const tiles = new Map<string, PlacedTile>();
    let joined = 0;
    const elements = gallery.querySelectorAll<HTMLElement>(":scope > [data-gallery-tile]");
    for (const [index, element] of elements.entries()) {
      const key = element.dataset.galleryTile!;
      const box = boxes[index];
      if (!box) continue;
      const placed = last.tiles.get(key);
      if (!placed) {
        // The row brings its first tiles in with it.
        if (!first && preference !== "off") {
          element.animate(
            [
              { opacity: 0, ...(preference === "full" && { transform: "scale(0.96)" }) },
              { opacity: 1, ...(preference === "full" && { transform: "none" }) },
            ],
            {
              duration: ARRIVE_MS,
              delay: Math.min(joined++ * ROW_STAGGER_MS, MAX_ROW_DELAY_MS),
              easing: ARRIVE_EASING,
              fill: "backwards",
            },
          );
        }
        tiles.set(key, { box });
        continue;
      }
      if (
        placed.box.left === box.left &&
        placed.box.top === box.top &&
        placed.box.width === box.width &&
        placed.box.height === box.height
      ) {
        tiles.set(key, placed);
        continue;
      }
      if (preference === "full") {
        tiles.set(key, { box, motion: slideTile(element, placed, box) });
      } else {
        placed.motion?.animation.cancel();
        tiles.set(key, { box });
      }
    }
    placedRef.current = { width, tiles };
  });
}
