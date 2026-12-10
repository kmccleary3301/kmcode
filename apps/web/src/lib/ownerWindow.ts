import { createContext, use } from "react";

/** The window that owns the rendered surface, which can differ from the app's main window. */
export const OwnerWindowContext = createContext<Window | null>(null);

export function useOwnerWindow(): Window | null {
  return use(OwnerWindowContext) ?? (typeof window === "undefined" ? null : window);
}

/** Cross-realm equivalent of `target instanceof Element`. */
export function isElementOfAnyWindow(target: EventTarget | null): target is Element {
  return (
    typeof target === "object" && target !== null && "nodeType" in target && target.nodeType === 1
  );
}
