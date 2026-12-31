import { screensModule as screens } from "../../../native/screensModule";

let keyboardUntil = 0;

export function setNativePageMotion(enabled: boolean, length: number) {
  screens?.setPageMotion?.(`length:${length}`);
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
