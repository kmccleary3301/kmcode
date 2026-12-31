import { requireNativeModule } from "expo";
import { Platform } from "react-native";

import type { InterfaceMotion } from "../lib/appearancePresets";

const native =
  Platform.OS === "android"
    ? requireNativeModule<{
        holdScreen(): Promise<void>;
        releaseScreen(): Promise<void>;
      }>("T3NativeControls")
    : null;

let held = false;

/** Applies a new theme or font so that Android fades to it instead of cutting. */
export async function changeLook(apply: () => void, motion: InterfaceMotion): Promise<void> {
  if (native && motion !== "immediate") {
    // Without the picture the look still has to change.
    await native.holdScreen().catch(() => undefined);
    held = true;
  }
  apply();
}

/** Lets a held screen fade once the look it covers has been committed. */
export function lookCommitted(): void {
  if (!held) return;
  held = false;
  void native?.releaseScreen();
}
