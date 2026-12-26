import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { RunId } from "@t3tools/contracts/baseSchemas";

// A reply can split into several native documents (details, artifacts, etc.).
// Only mounted documents that actually streamed can hold a turn open.
export class MarkdownReveals {
  private readonly pending = new Map<RunId | null, number>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  active(run: RunId | null) {
    return this.pending.has(run);
  }

  begin(run: RunId | null) {
    const count = this.pending.get(run) ?? 0;
    this.pending.set(run, count + 1);
    if (!count) this.listeners.forEach((notify) => notify());
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const left = (this.pending.get(run) ?? 1) - 1;
      if (left) this.pending.set(run, left);
      else {
        this.pending.delete(run);
        this.listeners.forEach((notify) => notify());
      }
    };
  }
}

export const MarkdownReveal = createContext<(() => () => void) | undefined>(undefined);

export function useMarkdownReveal(streaming: boolean) {
  const begin = useContext(MarkdownReveal);
  const finish = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native view never emits its end event if a scroll or a document split unmounts it.
  useLayoutEffect(() => {
    if (!begin) return;
    return () => {
      finish.current?.();
      finish.current = null;
    };
  }, [begin]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Turning off streaming starts the native drain. Only onStreamingEnd completes it.
  useLayoutEffect(() => {
    if (streaming && begin && !finish.current) finish.current = begin();
  }, [begin, streaming]);
  return () => {
    if (streaming) return;
    finish.current?.();
    finish.current = null;
  };
}
