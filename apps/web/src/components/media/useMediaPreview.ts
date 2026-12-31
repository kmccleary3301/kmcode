import { useAtomValue } from "@effect/atom-react";
import { loadMediaPreview } from "@t3tools/shared/mediaPreview";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

type Preview = Awaited<ReturnType<typeof loadMediaPreview>>;
type Kind = "audio" | "video";

const empty = Atom.make(AsyncResult.initial<Preview>());
function previewFamily(kind: Kind) {
  return Atom.family((src: string) =>
    Atom.make(Effect.promise((signal) => loadMediaPreview(src, kind, signal))).pipe(
      Atom.withLabel("media-preview"),
    ),
  );
}
const previews = { audio: previewFamily("audio"), video: previewFamily("video") };

export function useMediaPreview(src: string | null, kind: Kind) {
  const result = useAtomValue(src?.includes("/api/assets/") ? previews[kind](src) : empty);
  return AsyncResult.isSuccess(result) ? result.value : null;
}

export function mediaTime(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const hours = Math.floor(minutes / 60);
  const mm = hours ? `${hours}:${String(minutes % 60).padStart(2, "0")}` : String(minutes);
  return `${mm}:${String(whole % 60).padStart(2, "0")}`;
}
