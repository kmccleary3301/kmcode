import { secondTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

const stopped = () => () => {};

/** The current second. With `ticking` off it is read once per render and never causes one. */
export function useNowSecond(ticking = true): number {
  return useSyncExternalStore(
    ticking ? secondTick.subscribe : stopped,
    secondTick.getSnapshot,
    secondTick.getSnapshot,
  );
}
