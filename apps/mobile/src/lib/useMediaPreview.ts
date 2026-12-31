import { useAtomValue } from "@effect/atom-react";
import { loadMediaPreview } from "@t3tools/client-runtime/media-source";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";

type Preview = Awaited<ReturnType<typeof loadMediaPreview>>;
type Kind = "audio" | "video";

// The registry shares a request across readers and aborts it when the last one leaves.
const previewAtom = Atom.family(({ src, kind }: { src: string; kind: Kind }) =>
  Atom.make(Effect.promise((signal) => loadMediaPreview(src, kind, signal))).pipe(
    Atom.withLabel("media-preview"),
  ),
);
const empty = Atom.make(AsyncResult.initial<Preview>());

export function useMediaPreview(src: string | null, kind: Kind) {
  const result = useAtomValue(src?.includes("/api/assets/") ? previewAtom({ src, kind }) : empty);
  return AsyncResult.isSuccess(result) ? result.value : null;
}

export function mediaTime(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const minutes = Math.floor(value / 60);
  const rest = String(value % 60).padStart(2, "0");
  if (minutes < 60) return `${minutes}:${rest}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${rest}`;
}
