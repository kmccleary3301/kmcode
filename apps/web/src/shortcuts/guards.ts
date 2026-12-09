export function blockConfirmationShortcut(event: KeyboardEvent): boolean {
  const { target } = event;
  if (
    typeof Element === "undefined" ||
    !(target instanceof Element) ||
    !target.closest('[role="alertdialog"]')
  ) {
    return false;
  }
  const activatesButton =
    typeof HTMLButtonElement !== "undefined" &&
    target instanceof HTMLButtonElement &&
    !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) &&
    (event.key === "Enter" || event.key === " ");
  if (!activatesButton) event.preventDefault();
  return true;
}

export function isInsideKeybindingCapture(target: EventTarget | null): boolean {
  return (
    typeof Element !== "undefined" &&
    target instanceof Element &&
    target.closest("[data-keybinding-capture]") !== null
  );
}
