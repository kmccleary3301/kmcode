import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Image } from "expo-image";
import { useIsFocused } from "@react-navigation/native";
import type { VideoThumbnail } from "expo-video";
import { useState } from "react";
import { StyleSheet } from "react-native";
import Animated from "react-native-reanimated";

import type { DraftComposerFileAttachment } from "../lib/composerImages";
import { loadLocalAttachmentPreview } from "../lib/localAttachmentPreview";
import { cachedVideoThumbnail, loadVideoThumbnail } from "../lib/videoThumbnails";
import { fadeStyle } from "./ui/Motion";

interface VideoThumbnailTarget {
  readonly cacheKey: string;
  readonly source: string | DraftComposerFileAttachment;
}

// Plain-object keys compare structurally (Effect `Equal`/`Hash`).
const videoThumbnailAtom = Atom.family((target: VideoThumbnailTarget) =>
  Atom.make(
    Effect.promise((signal) =>
      loadVideoThumbnail(
        target.cacheKey,
        async (sourceSignal) =>
          typeof target.source === "string"
            ? { uri: target.source, dispose: () => undefined }
            : loadLocalAttachmentPreview(target.source, sourceSignal),
        signal,
      ),
    ),
  ).pipe(Atom.withLabel(`video-thumbnail:${target.cacheKey}`)),
);

const noVideoThumbnail = Atom.make(AsyncResult.initial<VideoThumbnail | null>()).pipe(
  Atom.withLabel("video-thumbnail:none"),
);

export function VideoThumbnailImage(props: {
  readonly cacheKey: string;
  readonly source: string | DraftComposerFileAttachment | null;
  readonly poster?: string;
  readonly onSize?: (size: { width: number; height: number }) => void;
  readonly contentFit?: "cover" | "contain";
}) {
  const { cacheKey, source } = props;
  // Extraction starts only while the screen is focused; leaving it skips queued loads.
  const isFocused = useIsFocused();
  // Only the local draft may open a native player to extract artwork before Play.
  const local = typeof source !== "string" || /^(file|content):/i.test(source);
  const loaded = useAtomValue(
    source && local && isFocused ? videoThumbnailAtom({ cacheKey, source }) : noVideoThumbnail,
  );
  const thumbnail =
    (loaded._tag === "Success" ? loaded.value : null) ?? cachedVideoThumbnail(cacheKey);

  // iOS draws a frame object the moment its prop is set, with the contentFit the view has then,
  // and a later contentFit never refits it. Send the frame after mount so contentFit is set first.
  const [laidOut, setLaidOut] = useState(false);
  // One that was not ready yet fades in.
  const [shown, setShown] = useState(Boolean(props.poster ?? thumbnail));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, fadeStyle(shown)]}>
      <Image
        onLayout={() => setLaidOut(true)}
        source={laidOut ? (props.poster ?? thumbnail) : null}
        onLoad={({ source: { width, height } }) => {
          setShown(true);
          props.onSize?.({ width, height });
        }}
        style={StyleSheet.absoluteFill}
        contentFit={props.contentFit ?? "cover"}
        recyclingKey={cacheKey}
        accessible={false}
      />
    </Animated.View>
  );
}
