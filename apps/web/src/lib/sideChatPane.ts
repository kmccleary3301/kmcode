import type { LinkedThreadTarget } from "@t3tools/client-runtime/linked-thread";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useRightPanelStore } from "../rightPanelStore";

/** How a click asked a linked thread to open. */
export type LinkedThreadOpenIntent = "primary" | "alternate" | "panel" | "main";

/** Opens a linked thread beside its source, or on the main screen when requested. */
export function openLinkedThreadRead(input: {
  readonly panelRef: ScopedThreadRef | null;
  readonly target: LinkedThreadTarget;
  readonly intent: LinkedThreadOpenIntent;
  readonly navigateOnMain: () => void;
}): void {
  const { panelRef, target, intent } = input;
  const openInPanel = panelRef !== null && (intent === "primary" || intent === "panel");
  if (openInPanel && panelRef !== null) {
    useRightPanelStore.getState().openLinkedThread(panelRef, target);
    return;
  }
  input.navigateOnMain();
}
