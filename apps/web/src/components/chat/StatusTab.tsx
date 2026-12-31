import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { usePresence } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";

/**
 * What a tab above the composer holds. The tab opens from nothing to fit it, follows it as its
 * text changes, and closes back to nothing.
 */
export function StatusTabContent({ children }: { readonly children: ReactNode }) {
  const contentRef = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows how wide the tab's text is, and a width can only ease between two lengths
  useLayoutEffect(() => {
    const content = contentRef.current;
    const tab = content?.parentElement;
    if (!content || !tab) return;
    const fit = () =>
      tab.style.setProperty("--status-tab-width", `${content.getBoundingClientRect().width}px`);
    fit();
    return observeResize(content, fit);
  }, []);
  return (
    <span ref={contentRef} data-composer-status-bump-content>
      {children}
    </span>
  );
}

/** Keeps the last value a tab showed until the tab has closed. */
export function usePresentValue<Value>(
  value: Value | null,
): { readonly value: Value; readonly shown: boolean } | null {
  const presence = usePresence(value !== null);
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(() => value);
  const present = value ?? last;
  return presence.mounted && present !== null ? { value: present, shown: presence.shown } : null;
}
