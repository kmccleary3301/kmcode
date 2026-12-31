import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import Animated, {
  LayoutAnimationConfig,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { FADE_IN, FADE_OUT, useMobileMotion } from "./ui/Motion";
import { useListMotion } from "./ui/ListMotion";
import { useGT, useMessages } from "gt-react-native";
import { resolveMarkedText } from "@t3tools/client-runtime/errors";
import { FilePreviewGallery, useFilePreviewGallery } from "./ui/FilePreviewGallery";
import { composerImageGallery } from "../lib/composerImageGallery";
import { SymbolView } from "./ui/AppSymbol";
import { wholeUploadPercent } from "@t3tools/client-runtime/upload-progress";
import { imageMimeType } from "@t3tools/shared/image";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { ThreadInlineFilePreview } from "../features/threads/ThreadInlineFilePreview";
import { videoMimeType } from "@t3tools/shared/video";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Paths } from "expo-file-system";
import { Image } from "expo-image";
import { MessageBubble } from "../features/threads/MessageBubble";
import { Platform, ScrollView, View } from "react-native";

import { AppText as Text } from "./ui/AppText";
import { AppActivityIndicator } from "./ui/AppActivityIndicator";
import { PressScale } from "./ui/PressScale";
import { MaterializedPreviewKey, materializedPreviewAtom } from "../lib/composerImagePreview";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { MOBILE_MOTION } from "../lib/designTokens";
import { MOBILE_EASING } from "../lib/easing";
import {
  isFileBackedComposerAttachment,
  type DraftComposerAttachment,
  type DraftComposerFileAttachment,
  type DraftComposerImageAttachment,
} from "../lib/composerImages";
import { resolveOwnedComposerAttachmentFileUri } from "../lib/composerAttachmentFiles";
import { rememberDraftImage } from "../lib/sentImageHandoff";
import { VideoAttachmentTile } from "./VideoAttachmentTile";
import { type MediaActionsSource } from "../lib/mediaActionsSource";
import { PresentationSource } from "./ui/NativePresentation";
import type { FilePreviewSource } from "./ui/FilePreviewModal";
import { isPdfFile } from "../lib/filePreview";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  retryComposerAttachmentUpload,
  useComposerAttachmentUploadState,
} from "../state/composer-attachment-uploads";

export interface ComposerAttachmentStripProps {
  readonly environmentId?: EnvironmentId;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly onRemove: (imageId: string) => void;
  readonly onPressPreview?: (source: FilePreviewSource) => void;
  readonly onPressVideo?: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
  readonly onPressDocument?: (attachment: DraftComposerFileAttachment) => void;
  readonly imageSize?: number;
  readonly imageBorderRadius?: number;
  readonly removeButtonPlacement?: "overlay" | "gutter";
  /** Pasted images still being prepared, shown as placeholders after the attachments. */
  readonly pendingImageCount?: number;
  readonly exiting?: ComponentProps<typeof Animated.View>["exiting"];
}

// Clips like "hidden", which would also squeeze what is inside into the room it opens from.
const ROOM_CLIP = { overflow: "scroll" } as const;
const ROOM_TIMING = {
  duration: MOBILE_MOTION.enter,
  easing: MOBILE_EASING.enter,
  reduceMotion: ReduceMotion.System,
} as const;

/**
 * A send flies the attachments out as bubbles, so in the commit that clears the draft a new, closed
 * room has to take the place of the old one. Anything else that empties it lets it close slowly.
 */
export function useComposerAttachmentRoomKey(draftKey: string, filled: boolean, sending: boolean) {
  const [room, setRoom] = useState({ filled, sent: 0 });
  if (room.filled !== filled) setRoom({ filled, sent: room.sent + (sending && !filled ? 1 : 0) });
  return `${draftKey}:${room.sent}`;
}

/** The room attachments take above the words, opening and closing with the composer around it. */
export function ComposerAttachmentRoom({
  open,
  children,
}: {
  readonly open: boolean;
  readonly children: ReactNode;
}) {
  const { reduced } = useMobileMotion();
  // Attachments that were here first take their height as it is laid out.
  const placed = useRef(!open);
  const [initial] = useState(open ? undefined : 0);
  const room = useSharedValue<number | undefined>(initial);
  useAnimatedReaction(
    () => open,
    (next, previous) => {
      if (next || !previous) return;
      room.set(reduced ? 0 : withTiming(0, ROOM_TIMING));
    },
    [open, reduced],
  );
  const style = useAnimatedStyle(() => ({ height: room.get() }));
  return (
    <Animated.View style={[ROOM_CLIP, style]}>
      <View
        onLayout={(event) => {
          const { height } = event.nativeEvent.layout;
          if (height === 0) return;
          room.set(placed.current && !reduced ? withTiming(height, ROOM_TIMING) : height);
          placed.current = true;
        }}
      >
        <LayoutAnimationConfig skipEntering>{open ? children : null}</LayoutAnimationConfig>
      </View>
    </Animated.View>
  );
}

type ComposerAttachmentThumbnailProps = {
  readonly environmentId?: EnvironmentId;
  readonly attachment: DraftComposerAttachment;
  readonly size: number;
  readonly borderRadius: number;
  readonly compact?: boolean;
  readonly onPressPreview?: (source: FilePreviewSource) => void;
  readonly onPressVideo?: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
  readonly onPressDocument?: (attachment: DraftComposerFileAttachment) => void;
};

export function ComposerAttachmentThumbnail(props: ComposerAttachmentThumbnailProps) {
  const gt = useGT();
  const m = useMessages();
  const upload = useComposerAttachmentUploadState(props.environmentId, props.attachment.id);
  const { attachment } = props;
  const duration = attachment.type === "file" ? voiceMessageDuration(attachment) : null;
  const name = duration === null ? attachment.name : gt`Audio`;
  return (
    <View style={duration === null ? { width: props.size, height: props.size } : undefined}>
      {duration !== null && attachment.type === "file" ? (
        <ThreadInlineFilePreview
          draft
          source={{ kind: "document", attachment }}
          voiceDuration={duration}
          onOpen={props.onPressDocument ? () => props.onPressDocument?.(attachment) : undefined}
        />
      ) : (
        <ComposerAttachmentContent {...props} />
      )}
      {upload?.status === "failed" ? (
        <View
          pointerEvents="none"
          className="absolute inset-0 border-2 border-danger-foreground"
          style={{ borderRadius: props.borderRadius }}
        />
      ) : null}
      {upload && upload.status !== "ready" ? (
        <PressScale
          accessibilityRole={upload.status === "failed" ? "button" : "text"}
          accessibilityLabel={
            upload.status === "failed"
              ? gt`Retry uploading ${{ name }}`
              : gt`Uploading ${{ name }}, ${{ percent: wholeUploadPercent(upload.progress) }}%`
          }
          accessibilityHint={
            upload.status === "failed"
              ? upload.i18nMessage
                ? resolveMarkedText(upload.i18nMessage, m)
                : upload.reason
              : undefined
          }
          disabled={upload.status !== "failed"}
          onPress={() =>
            props.environmentId &&
            retryComposerAttachmentUpload(props.environmentId, props.attachment.id)
          }
          className="absolute bottom-0.5 left-0.5"
          contentClassName="flex-row items-center gap-0.5 rounded-full bg-black/70 px-1 py-0.5"
          style={duration === null ? undefined : { left: 54, bottom: 14 }}
        >
          <SymbolView
            name={upload.status === "failed" ? "arrow.clockwise" : "arrow.up"}
            size={props.compact ? 8 : 10}
            tintColor="#ffffff"
            type="monochrome"
          />
          {!props.compact ? (
            <Text className="text-2xs text-white">
              {upload.status === "failed" ? gt`Retry` : `${wholeUploadPercent(upload.progress)}%`}
            </Text>
          ) : null}
        </PressScale>
      ) : null}
    </View>
  );
}

/** Fabric re-parses URLs each layout; large data URLs can stall and abort commits. */
const INLINE_PREVIEW_FALLBACK_MAX_CHARS = 256_000;

const noMaterializedPreview = Atom.make(AsyncResult.initial<string | null>()).pipe(
  Atom.withLabel("composer-image-preview:none"),
);

function useComposerImagePreviewUri(attachment: DraftComposerImageAttachment): string | null {
  const { fileUri, previewUri } = attachment;
  const inlinePreview = fileUri === undefined && previewUri.startsWith("data:");
  const materialized = useAtomValue(
    inlinePreview
      ? materializedPreviewAtom(new MaterializedPreviewKey(attachment))
      : noMaterializedPreview,
  );
  if (fileUri !== undefined) {
    // Reinstalls move the app container, so a stored file URI may point at the old one.
    const owned = resolveOwnedComposerAttachmentFileUri(fileUri, Paths.document.uri);
    if (owned !== null) return owned;
    return previewUri.startsWith("data:") ? fileUri : previewUri;
  }
  if (inlinePreview) {
    if (!AsyncResult.isSuccess(materialized)) return null;
    return (
      materialized.value ??
      (previewUri.length <= INLINE_PREVIEW_FALLBACK_MAX_CHARS ? previewUri : null)
    );
  }
  return previewUri;
}

function ComposerImageAttachment(
  props: ComposerAttachmentThumbnailProps & { readonly attachment: DraftComposerImageAttachment },
) {
  const gt = useGT();
  const { attachment } = props;
  const withGallery = useFilePreviewGallery();
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const previewUri = useComposerImagePreviewUri(attachment);
  const sourceIdentifier = `draft-image:${attachment.id}`;
  return (
    <PresentationSource identifier={sourceIdentifier}>
      <PressScale
        accessibilityRole="imagebutton"
        accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
        disabled={!props.onPressPreview}
        onPress={() =>
          props.onPressPreview?.(
            withGallery(
              isFileBackedComposerAttachment(attachment)
                ? { kind: "image", attachment, name: attachment.name, sourceIdentifier }
                : {
                    kind: "image",
                    uri: attachment.dataUrl ?? attachment.previewUri,
                    name: attachment.name,
                    sourceIdentifier,
                  },
            ),
          )
        }
      >
        <MessageBubble
          kind="draft"
          messageId={attachment.id}
          color={undefined}
          cornerRadius={props.borderRadius}
          style={style}
        >
          <Image
            source={previewUri === null ? undefined : { uri: previewUri }}
            style={style}
            className="bg-subtle"
            contentFit="cover"
            transition={0}
            onLoad={({ source }) => {
              if (previewUri !== null)
                rememberDraftImage(attachment.id, {
                  uri: previewUri,
                  size: { width: source.width, height: source.height },
                  aspectRatio: source.width / source.height,
                });
            }}
          />
        </MessageBubble>
      </PressScale>
    </PresentationSource>
  );
}

function ComposerAttachmentContent(props: ComposerAttachmentThumbnailProps) {
  const { attachment } = props;
  // The document picker types every pick as a plain file, so a picture arrives here as one.
  if (attachment.type === "image" || imageMimeType(attachment) !== null) {
    const { source: _droppedSource, ...rest } = attachment;
    return (
      <ComposerImageAttachment
        {...props}
        attachment={
          attachment.type === "image"
            ? attachment
            : { ...rest, type: "image", previewUri: attachment.fileUri }
        }
      />
    );
  }
  const onPressVideo = props.onPressVideo;
  if (onPressVideo && videoMimeType(attachment) !== null) {
    return (
      <ComposerVideoAttachment {...props} attachment={attachment} onPressVideo={onPressVideo} />
    );
  }
  return <ComposerFileAttachment {...props} attachment={attachment} />;
}

function ComposerFileAttachment(
  props: ComposerAttachmentThumbnailProps & { readonly attachment: DraftComposerFileAttachment },
) {
  const gt = useGT();
  const { attachment } = props;
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const canPreview = isPdfFile(attachment) && props.onPressPreview !== undefined;
  const sourceIdentifier = `draft-file:${attachment.id}`;
  const onPressDocument = props.onPressDocument;
  const upload = useComposerAttachmentUploadState(props.environmentId, attachment.id);
  const showsUploadBadge = upload !== undefined && upload.status !== "ready";
  return (
    <>
      <PresentationSource identifier={sourceIdentifier}>
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
          disabled={!canPreview && onPressDocument === undefined}
          onPress={() =>
            canPreview
              ? props.onPressPreview?.({
                  kind: "pdf",
                  name: attachment.name,
                  attachment,
                  sourceIdentifier,
                })
              : onPressDocument?.(attachment)
          }
          contentClassName={
            props.compact
              ? "items-center justify-center bg-subtle"
              : `items-center justify-center gap-1 bg-subtle px-2${showsUploadBadge ? " pb-4" : ""}`
          }
          contentStyle={style}
        >
          <PierreEntryIcon path={attachment.name} kind="file" size={props.compact ? 15 : 22} />
          {!props.compact ? (
            <Text className="w-full text-center text-2xs text-foreground" numberOfLines={1}>
              {attachment.name}
            </Text>
          ) : null}
        </PressScale>
      </PresentationSource>
    </>
  );
}

function ComposerVideoAttachment(props: {
  readonly attachment: DraftComposerFileAttachment;
  readonly size: number;
  readonly borderRadius: number;
  readonly compact?: boolean;
  readonly onPressVideo: (
    attachment: DraftComposerFileAttachment,
    sourceIdentifier: string,
  ) => void;
}) {
  const { attachment } = props;
  const sourceIdentifier = `draft:${attachment.id}`;
  const style = { width: props.size, height: props.size, borderRadius: props.borderRadius };
  const actionsSource: MediaActionsSource = {
    name: attachment.name,
    mimeType: videoMimeType(attachment) ?? attachment.mimeType,
    sourceIdentifier,
    attachment,
  };

  return (
    <VideoAttachmentTile
      name={attachment.name}
      sourceIdentifier={sourceIdentifier}
      thumbnailSource={attachment}
      compact={props.compact}
      onPress={() => props.onPressVideo(attachment, sourceIdentifier)}
      actionsSource={actionsSource}
      style={style}
    />
  );
}

export function ComposerAttachmentStrip(props: ComposerAttachmentStripProps) {
  const gt = useGT();
  const move = useListMotion({ horizontal: true });
  const audio = gt`Audio`;
  const gallery = composerImageGallery(props.attachments);
  const size = props.imageSize ?? 72;
  const radius = props.imageBorderRadius ?? 16;
  const removeButtonPlacement = props.removeButtonPlacement ?? "overlay";
  const removeButtonGutter = removeButtonPlacement === "gutter" ? 10 : 0;
  const exiting = props.exiting ?? (Platform.OS === "android" ? undefined : FADE_OUT);

  const pendingImageCount = props.pendingImageCount ?? 0;
  if (props.attachments.length === 0 && pendingImageCount === 0) {
    return null;
  }

  return (
    <FilePreviewGallery value={gallery}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        className="grow-0"
      >
        <LayoutAnimationConfig skipEntering>
          <View className="flex-row gap-2.5">
            {props.attachments.map((attachment) => (
              <Animated.View
                entering={FADE_IN}
                exiting={exiting}
                layout={move}
                key={attachment.id}
                className="relative"
                style={{
                  paddingTop: removeButtonGutter,
                  paddingRight: voiceMessageDuration(attachment) === null ? removeButtonGutter : 28,
                }}
              >
                <ComposerAttachmentThumbnail
                  environmentId={props.environmentId}
                  attachment={attachment}
                  size={size}
                  borderRadius={radius}
                  onPressPreview={props.onPressPreview}
                  onPressVideo={props.onPressVideo}
                  onPressDocument={props.onPressDocument}
                />
                <PressScale
                  accessibilityRole="button"
                  accessibilityLabel={gt`Remove ${{ name: voiceMessageDuration(attachment) === null ? attachment.name : audio }}`}
                  className="absolute size-12 items-center justify-center"
                  contentClassName="size-6 items-center justify-center rounded-full bg-black/55"
                  style={{
                    top: removeButtonPlacement === "gutter" ? 0 : -8,
                    right: removeButtonPlacement === "gutter" ? 0 : -8,
                  }}
                  onPress={() => props.onRemove(attachment.id)}
                >
                  <SymbolView
                    name="xmark"
                    size={9}
                    tintColor="#ffffff"
                    type="monochrome"
                    weight="bold"
                  />
                </PressScale>
              </Animated.View>
            ))}
            {Array.from({ length: pendingImageCount }, (_, index) => (
              <Animated.View
                entering={FADE_IN}
                exiting={exiting}
                layout={move}
                key={`pending-${index}`}
                accessibilityLabel={gt`Preparing pasted image`}
                className="items-center justify-center bg-subtle"
                style={{
                  width: size,
                  height: size,
                  borderRadius: radius,
                  marginTop: removeButtonGutter,
                }}
              >
                <AppActivityIndicator />
              </Animated.View>
            ))}
          </View>
        </LayoutAnimationConfig>
      </ScrollView>
    </FilePreviewGallery>
  );
}
