import type {
  DesktopCuaLivePreviewEvent,
  DesktopCuaLivePreviewFrameEvent,
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { computerUseFrame } from "@t3tools/shared/toolOutput";
import { useGT } from "gt-react";
import { Layers2Icon, Maximize2Icon, XIcon } from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useAssetUrlState } from "~/assets/assetUrls";
import { useClientSettings } from "~/hooks/useSettings";
import { observeResize } from "~/lib/observeResize";
import type { PreviewMiniPlayerSize } from "~/previewMiniPlayerStore";
import { useChatCanvas } from "../chat/ChatCanvasContext";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import type { ComputerFrame } from "./computerFrames";
import {
  stepPreviewMiniPlayerGesture,
  type PreviewMiniPlayerGesture,
} from "./previewMiniPlayerGesture";
import {
  resolvePreviewMiniPlayerFrame,
  type PreviewMiniPlayerFrame,
} from "./previewMiniPlayerLayout";
import "./computerUsePreview.css";

function useFrameAsset(thread: ScopedThreadRef, frame: ComputerFrame | undefined) {
  return useAssetUrlState(
    thread.environmentId,
    frame
      ? {
          _tag: "tool-output-image",
          threadId: thread.threadId,
          itemId: frame.itemId,
          index: frame.index,
        }
      : null,
  );
}

export function ComputerTraceThumbnail(props: {
  row: OrchestrationV2ProjectedTurnItem;
  environmentId: EnvironmentId;
  open: (src: string, alt: string) => void;
}) {
  const { row } = props;
  const gt = useGT();
  const item = row.item;
  const marker =
    item.type === "dynamic_tool" &&
    item.status === "completed" &&
    row.visibility === "local" &&
    row.sourceThreadId === item.threadId
      ? computerUseFrame(item.toolName, item.output)
      : undefined;
  const asset = useFrameAsset(
    { environmentId: props.environmentId, threadId: row.sourceThreadId },
    marker && marker !== "suppressed" ? { ...marker, itemId: row.sourceItemId } : undefined,
  );
  if (asset._tag !== "Success") return null;
  return (
    <button
      type="button"
      aria-label={gt`Open preview`}
      data-computer-thumbnail
      className="motion-press aspect-3/2 w-12 shrink-0 overflow-hidden rounded-md bg-muted outline-1 -outline-offset-1 outline-border focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onClick={() => props.open(asset.url, gt`Computer use`)}
    >
      <img
        src={asset.url}
        alt=""
        loading="lazy"
        className="size-full object-cover object-left-top"
      />
    </button>
  );
}

interface PreviewProps {
  thread: ScopedThreadRef;
  frames: readonly ComputerFrame[];
  composerHeight: number;
  detailsOpen: boolean;
  /** Covers the whole chat pane, so the preview can be dragged anywhere in it. */
  layer: HTMLElement | null;
  open: (image: ExpandedImagePreview) => void;
}

let latestLiveDesktopFrame: DesktopCuaLivePreviewFrameEvent | null = null;
const liveDesktopListeners = new Set<() => void>();
const disabledLiveDesktopListeners = new Set<() => void>();
let unsubscribeDesktopLivePreview: (() => void) | null = null;

function ensureDesktopLivePreviewSubscribed(): void {
  if (unsubscribeDesktopLivePreview !== null || typeof window === "undefined") return;
  const api = window.desktopBridge?.cuaLivePreview;
  if (api === undefined) return;
  unsubscribeDesktopLivePreview = api.onEvent((event: DesktopCuaLivePreviewEvent) => {
    if (event.type === "frame" && liveDesktopListeners.size === 0) {
      latestLiveDesktopFrame = null;
      void window.desktopBridge?.cuaLivePreview?.close("floating_preview_disabled");
      return;
    }
    latestLiveDesktopFrame = event.type === "frame" ? event : null;
    for (const listener of Array.from(liveDesktopListeners)) {
      listener();
    }
  });
}

function maybeReleaseDesktopLivePreviewSubscription(): void {
  if (liveDesktopListeners.size > 0 || disabledLiveDesktopListeners.size > 0) return;
  unsubscribeDesktopLivePreview?.();
  unsubscribeDesktopLivePreview = null;
  latestLiveDesktopFrame = null;
}

function subscribeLiveDesktopFrame(listener: () => void): () => void {
  liveDesktopListeners.add(listener);
  ensureDesktopLivePreviewSubscribed();
  return () => {
    liveDesktopListeners.delete(listener);
    maybeReleaseDesktopLivePreviewSubscription();
  };
}

function subscribeDisabledLiveDesktopFrame(listener: () => void): () => void {
  disabledLiveDesktopListeners.add(listener);
  ensureDesktopLivePreviewSubscribed();
  if (latestLiveDesktopFrame !== null && liveDesktopListeners.size === 0) {
    latestLiveDesktopFrame = null;
    void window.desktopBridge?.cuaLivePreview?.close("floating_preview_disabled");
  }
  return () => {
    disabledLiveDesktopListeners.delete(listener);
    maybeReleaseDesktopLivePreviewSubscription();
  };
}

const getNullLiveDesktopFrame = () => null;

/** The stream reaches every open chat, so each one shows only its own thread's window. */
function useLiveDesktopPreviewFrame(
  enabled: boolean,
  threadId: ThreadId,
): DesktopCuaLivePreviewFrameEvent | null {
  return useSyncExternalStore(
    enabled ? subscribeLiveDesktopFrame : subscribeDisabledLiveDesktopFrame,
    () =>
      enabled && latestLiveDesktopFrame?.threadId === threadId ? latestLiveDesktopFrame : null,
    getNullLiveDesktopFrame,
  );
}

/** The layer's size, and where the chat canvas starts inside it. */
function useCanvasInLayer(layer: HTMLElement | null, canvas: HTMLElement | null) {
  const [pane, setPane] = useState<PreviewMiniPlayerFrame | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the floating layer and the canvas inside it after layout
  useLayoutEffect(() => {
    if (!layer || !canvas) return;
    const measure = () => {
      const outer = layer.getBoundingClientRect();
      const inner = canvas.getBoundingClientRect();
      setPane({
        x: inner.left - outer.left,
        y: inner.top - outer.top,
        width: outer.width,
        height: outer.height,
      });
    };
    measure();
    return observeResize([layer, canvas], measure);
  }, [layer, canvas]);
  return pane;
}

export function ComputerUsePreview(props: PreviewProps) {
  const [canvasElement, setCanvasElement] = useState<HTMLElement | null>(null);
  const pane = useCanvasInLayer(props.layer, canvasElement);
  const enabled = useClientSettings((settings) => settings.browserAutoShowFloatingPreview);
  const liveFrame = useLiveDesktopPreviewFrame(enabled, props.thread.threadId);
  const [closed, setClosed] = useState(false);
  const [dismissedLiveLeaseId, setDismissedLiveLeaseId] = useState<string | null>(null);
  const canvas = useChatCanvas();

  if (!enabled) return null;

  const activeLiveFrame =
    liveFrame !== null && liveFrame.leaseId !== dismissedLiveLeaseId ? liveFrame : null;
  const hasSnapshotFrames = !closed && props.frames.length > 0;
  if (!canvas || (!hasSnapshotFrames && activeLiveFrame === null)) return null;

  const top = canvas.detailsCardTopInset;
  const details = props.detailsOpen ? canvas.detailsCardPlacement : null;
  const width = details?.x ?? canvas.container.width;
  const height = canvas.container.height - top - props.composerHeight;
  const home =
    pane && width >= 240 && height >= 160 ? { x: pane.x, y: pane.y + top, width, height } : null;

  const handleClose = () => {
    setClosed(true);
    if (activeLiveFrame !== null) {
      setDismissedLiveLeaseId(activeLiveFrame.leaseId);
      void window.desktopBridge?.cuaLivePreview?.close("user_closed_preview");
    }
  };

  return (
    <>
      <div
        ref={setCanvasElement}
        aria-hidden
        className="pointer-events-none invisible absolute inset-0"
      />
      {props.layer && pane
        ? createPortal(
            <ComputerFrameAssets
              {...props}
              frames={hasSnapshotFrames ? props.frames : []}
              liveFrame={activeLiveFrame}
              container={pane}
              home={home}
              obstacle={canvas.layout.frame}
              close={handleClose}
            />,
            props.layer,
          )
        : null}
    </>
  );
}

interface FrameImage {
  readonly targetKey: string;
  readonly src: string;
  readonly dimensions: PreviewMiniPlayerSize | undefined;
  readonly liveLabel?: string | undefined;
  /** In the image's own pixels, for a window captured without transparent corners. */
  readonly cornerRadius?: number | undefined;
}

function ComputerFrameAssets(
  props: PreviewProps & {
    liveFrame: DesktopCuaLivePreviewFrameEvent | null;
    container: PreviewMiniPlayerSize;
    home: PreviewMiniPlayerFrame | null;
    obstacle: PreviewMiniPlayerFrame | null;
    close: () => void;
  },
) {
  const gt = useGT();
  const first = useFrameAsset(props.thread, props.frames[0]);
  const second = useFrameAsset(props.thread, props.frames[1]);
  const images: FrameImage[] = [];
  if (props.liveFrame !== null) {
    const label = props.liveFrame.appName ?? props.liveFrame.windowTitle;
    const liveWord = gt`Live`;
    images.push({
      targetKey: `live:${props.liveFrame.leaseId}`,
      src: `data:${props.liveFrame.mimeType};base64,${props.liveFrame.dataBase64}`,
      dimensions:
        props.liveFrame.width > 0 && props.liveFrame.height > 0
          ? { width: props.liveFrame.width, height: props.liveFrame.height }
          : undefined,
      liveLabel: label ? `${liveWord} · ${label}` : liveWord,
      cornerRadius: props.liveFrame.cornerRadius,
    });
  }
  for (const [index, asset] of [first, second].entries()) {
    const frame = props.frames[index];
    if (frame && asset._tag === "Success") {
      images.push({
        targetKey: frame.targetKey,
        src: asset.url,
        dimensions: asset.imageDimensions,
      });
    }
  }
  return (
    <ComputerPreviewStack
      images={images}
      container={props.container}
      home={props.home}
      obstacle={props.obstacle}
      open={props.open}
      close={props.close}
    />
  );
}

const corners = ["southwest", "southeast", "northwest", "northeast"] as const;
const defaultSource = { width: 16, height: 10 };

/** Where the user last left the preview, which unmounts between turns. */
let lastPlacement: PreviewMiniPlayerFrame | undefined;
function rememberPlacement(frame: PreviewMiniPlayerFrame) {
  lastPlacement = frame;
  return frame;
}

/** Starts at the top right of `home`, clear of the browser preview, in the container's coordinates. */
function homeFrame(
  home: PreviewMiniPlayerFrame,
  source: PreviewMiniPlayerSize,
  obstacle: PreviewMiniPlayerFrame | null,
): PreviewMiniPlayerFrame {
  const frame = resolvePreviewMiniPlayerFrame({
    position: null,
    width: Math.min(272, (288 * source.width) / source.height),
    source,
    container: home,
  });
  const x =
    obstacle && obstacle.x < frame.x + frame.width && obstacle.y < frame.y + frame.height + 24
      ? Math.max(12, obstacle.x - frame.width - 12)
      : frame.x;
  return { ...frame, x: home.x + x, y: home.y + frame.y };
}

export function ComputerPreviewStack({
  images,
  container,
  home,
  obstacle,
  open,
  close,
}: {
  images: readonly FrameImage[];
  /** Everywhere the preview can be dragged. */
  container: PreviewMiniPlayerSize;
  /** The part of the container it starts in; null while that is too small to show it. */
  home: PreviewMiniPlayerFrame | null;
  /** The browser preview, in the same coordinates as `home`'s contents. */
  obstacle: PreviewMiniPlayerFrame | null;
  open: PreviewProps["open"];
  close: () => void;
}) {
  const gt = useGT();
  const [selected, select] = useState<string>();
  const [placed, place] = useState(() => lastPlacement);
  const gesture = useRef<PreviewMiniPlayerGesture | null>(null);
  const dragged = useRef(false);
  const front = images.find((image) => image.targetKey === selected) ?? images[0];
  if (!front) return null;
  const source = front.dimensions ?? defaultSource;
  const frame = placed
    ? resolvePreviewMiniPlayerFrame({ position: placed, width: placed.width, source, container })
    : home && homeFrame(home, source, obstacle);
  if (!frame) return null;
  const begin = (
    event: PointerEvent<HTMLElement>,
    direction: PreviewMiniPlayerGesture["direction"],
  ) => {
    if (event.button !== 0 || !event.isPrimary || gesture.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragged.current = false;
    gesture.current = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      pointerX: event.clientX,
      pointerY: event.clientY,
      frame,
      direction,
      source,
      moved: false,
    };
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const current = gesture.current;
    if (!current) return;
    const step = stepPreviewMiniPlayerGesture(current, event, container);
    if (step.kind === "ignore") return;
    if (step.kind === "end") {
      gesture.current = null;
      return;
    }
    dragged.current = true;
    if (!current.moved) gesture.current = { ...current, moved: true };
    place(
      rememberPlacement(
        step.kind === "resize" ? step.frame : { ...current.frame, ...step.position },
      ),
    );
  };
  const end = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.pointerId === event.pointerId) gesture.current = null;
  };
  const expand = () =>
    open({
      images: images.map(({ src }) => ({ src, name: gt`Computer use` })),
      index: images.indexOf(front),
    });
  const next = images.find((image) => image !== front);
  return (
    <div
      role="group"
      aria-label={gt`Computer use`}
      data-computer-stack
      className="pointer-events-none absolute select-none will-change-transform [-webkit-app-region:no-drag]"
      // Electron updates window drag regions on layout, which a transform alone does not cause.
      style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      {images.map((image) => {
        const active = image === front;
        return (
          <button
            type="button"
            key={image.targetKey}
            data-front={active}
            aria-label={active ? gt`Open preview` : gt`Next media`}
            data-computer-screen
            className="pointer-events-auto absolute inset-0 touch-none rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            style={
              active
                ? undefined
                : {
                    transform: `translate(${frame.x > 28 ? -24 : 24}px,${frame.y + frame.height + 28 < container.height ? 18 : -18}px) scale(.98)`,
                  }
            }
            onPointerDown={active ? (event) => begin(event, null) : undefined}
            onClick={(event) => {
              if (!active) select(image.targetKey);
              else if (!event.detail || !dragged.current) expand();
            }}
          >
            <img
              className="pointer-events-none size-full rounded-xl object-contain"
              data-window-corners={image.cornerRadius !== undefined || undefined}
              style={
                image.cornerRadius === undefined
                  ? undefined
                  : ({
                      "--window-corner-radius": `${(image.cornerRadius * frame.width) / source.width}px`,
                    } as CSSProperties)
              }
              draggable={false}
              src={image.src}
              alt=""
            />
          </button>
        );
      })}
      <div
        data-computer-controls
        className="absolute top-2 left-2 z-20 flex rounded-lg bg-black/70 p-0.5 text-white shadow-sm"
      >
        <button type="button" aria-label={gt`Close floating preview`} onClick={close}>
          <XIcon />
        </button>
        {next ? (
          <button type="button" aria-label={gt`Next media`} onClick={() => select(next.targetKey)}>
            <Layers2Icon />
          </button>
        ) : null}
        <button type="button" aria-label={gt`Open preview`} onClick={expand}>
          <Maximize2Icon />
        </button>
      </div>
      {front.liveLabel ? (
        <div
          data-computer-live-badge
          className="pointer-events-none absolute top-2 right-2 z-20 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-black/75 px-2 py-0.5 text-3xs font-medium tracking-wide text-white shadow-sm"
        >
          <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
          <span className="max-w-32 truncate">{front.liveLabel}</span>
        </div>
      ) : null}
      {corners.map((corner) => (
        <div
          key={corner}
          data-computer-resize={corner}
          className="pointer-events-auto absolute z-20 size-4 touch-none"
          onPointerDown={(event) => begin(event, corner)}
        />
      ))}
    </div>
  );
}
