import { useAtomValue } from "@effect/atom-react";
import { loadMediaPreview } from "@t3tools/shared/mediaPreview";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

type Kind = "audio" | "video";

/** The poster is the video scaled down, so it has the video's shape on every host. */
async function posterShape(poster: string): Promise<number | null> {
  const image = new Image();
  image.src = poster;
  try {
    await image.decode();
  } catch {
    return null;
  }
  return image.naturalWidth / image.naturalHeight;
}

async function loadShapedPreview(src: string, kind: Kind, signal: AbortSignal) {
  const preview = await loadMediaPreview(src, kind, signal);
  return (
    preview && { ...preview, shape: preview.poster ? await posterShape(preview.poster) : null }
  );
}

type Preview = Awaited<ReturnType<typeof loadShapedPreview>>;

const empty = Atom.make(AsyncResult.initial<Preview>());
function previewFamily(kind: Kind) {
  return Atom.family((src: string) =>
    Atom.make(Effect.promise((signal) => loadShapedPreview(src, kind, signal))).pipe(
      // A row that scrolls back into view opens at its full size.
      Atom.setIdleTTL("10 minutes"),
      Atom.withLabel("media-preview"),
    ),
  );
}
const previews = { audio: previewFamily("audio"), video: previewFamily("video") };

function previewAtom(src: string | null, kind: Kind) {
  return src?.includes("/api/assets/") ? previews[kind](src) : empty;
}

export function useMediaPreview(src: string | null, kind: Kind) {
  const result = useAtomValue(previewAtom(src, kind));
  return AsyncResult.isSuccess(result) ? result.value : null;
}

const videoShapes = Atom.family((key: string) =>
  Atom.make((get) =>
    (JSON.parse(key) as Array<string | null>).map((src) => {
      const result = get(previewAtom(src, "video"));
      return AsyncResult.isSuccess(result) ? (result.value?.shape ?? null) : null;
    }),
  ),
);

/** Width over height of each video, once its preview is in. */
export function useVideoShapes(srcs: ReadonlyArray<string | null>): ReadonlyArray<number | null> {
  return useAtomValue(videoShapes(JSON.stringify(srcs)));
}

export function mediaTime(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const hours = Math.floor(minutes / 60);
  const mm = hours ? `${hours}:${String(minutes % 60).padStart(2, "0")}` : String(minutes);
  return `${mm}:${String(whole % 60).padStart(2, "0")}`;
}
