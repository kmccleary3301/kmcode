import * as Electron from "electron";

type BackgroundThrottlingHold = "startup" | "frame-capture" | "thread-popouts";

const holdsByContents = new WeakMap<Electron.WebContents, Set<BackgroundThrottlingHold>>();

/** Keeps WebContents awake while any foreground-only feature still needs it. */
export function holdBackgroundThrottlingOff(
  contents: Electron.WebContents,
  hold: BackgroundThrottlingHold,
  held: boolean,
): void {
  if (contents.isDestroyed()) return;
  let holds = holdsByContents.get(contents);
  if (held) {
    if (holds === undefined) {
      holds = new Set();
      holdsByContents.set(contents, holds);
    }
    if (!holds.has(hold)) {
      const wasUnheld = holds.size === 0;
      holds.add(hold);
      if (wasUnheld) contents.setBackgroundThrottling(false);
    }
    return;
  }

  if (holds === undefined || !holds.delete(hold)) return;
  if (holds.size === 0) {
    holdsByContents.delete(contents);
    contents.setBackgroundThrottling(true);
  }
}
