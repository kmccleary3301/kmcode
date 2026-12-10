import { createContext, use } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";

/** Popups use this target instead of leaving their owner window. */
export const PortalContainerContext = createContext<HTMLElement | null>(null);

export function usePortalContainer(): HTMLElement | null {
  const container = use(PortalContainerContext);
  const ownerWindow = useOwnerWindow();
  return container ?? ownerWindow?.document.body ?? null;
}
