// Android has no Modal.onDismiss. Only UIKit needs to finish dismissal before a sheet can open.
export function createPaletteDismissal(waitForUIKit: boolean) {
  let closing = false;
  let finish: (() => void) | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  function dispose() {
    if (fallback !== undefined) clearTimeout(fallback);
    fallback = undefined;
    finish = undefined;
  }
  function dismissed() {
    const action = finish;
    dispose();
    action?.();
  }
  function close(hide: () => void, action: () => void) {
    if (closing) return;
    closing = true;
    finish = action;
    if (waitForUIKit) fallback = setTimeout(dismissed, 400);
    hide();
    if (!waitForUIKit) dismissed();
  }
  return { close, dismissed, dispose };
}
