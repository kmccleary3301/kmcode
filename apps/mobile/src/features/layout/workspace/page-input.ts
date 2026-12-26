import { Platform, TurboModuleRegistry, type TurboModule } from "react-native";

interface ScreensModule extends TurboModule {
  setPageMotion?: (event: "instant" | "smooth" | "keyboard" | "pointer") => boolean;
}

const screens =
  Platform.OS === "android" ? TurboModuleRegistry.get<ScreensModule>("RNSModule") : null;
let keyboardUntil = 0;

export function setNativePageMotion(enabled: boolean) {
  screens?.setPageMotion?.(enabled ? "smooth" : "instant");
}

export function pageCommand() {
  keyboardUntil = performance.now() + 500;
  screens?.setPageMotion?.("keyboard");
}

export function pagePointer() {
  if (!keyboardUntil) return;
  keyboardUntil = 0;
  screens?.setPageMotion?.("pointer");
}

export function keyboardPageChange() {
  return performance.now() < keyboardUntil;
}
