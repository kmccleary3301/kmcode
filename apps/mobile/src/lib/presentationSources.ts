import { requireNativeModule, requireNativeView } from "expo";
import { findNodeHandle, type ViewInstance, type ViewProps } from "react-native";

export interface PresentationFrame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface FoundPicture extends PresentationFrame {
  readonly tag: number;
  /** Its pixels as the page shows them, for one `PictureTwin`. */
  readonly picture: { readonly id: number; readonly width: number; readonly height: number } | null;
}

const native = requireNativeModule<{
  find(tags: readonly number[], copy: boolean): Promise<FoundPicture | null>;
  show(tag: number, shown: boolean): Promise<void>;
}>("T3PictureTwin");

export const PictureTwin = requireNativeView<ViewProps & { readonly picture: number }>(
  "T3PictureTwin",
);

/** Where each picture stands on the page. Its full-screen copy leaves from there and returns to it. */
const sources = new Map<string, Set<ViewInstance>>();

export function registerPresentationSource(identifier: string, view: ViewInstance) {
  const views = sources.get(identifier) ?? new Set();
  sources.set(identifier, views.add(view));
  return () => {
    views.delete(view);
    if (views.size === 0 && sources.get(identifier) === views) sources.delete(identifier);
  };
}

/** The copy of a picture that is on the screen now, or null once it has scrolled away. */
export async function findPresentationSource(identifier: string | undefined, copy: boolean) {
  const views = identifier === undefined ? undefined : sources.get(identifier);
  if (!views) return null;
  const tags = Array.from(views, (view) => findNodeHandle(view)).filter(
    (tag): tag is number => typeof tag === "number",
  );
  return tags.length === 0 ? null : native.find(tags, copy);
}

export const showPresentationSource = (tag: number, shown: boolean) => void native.show(tag, shown);
