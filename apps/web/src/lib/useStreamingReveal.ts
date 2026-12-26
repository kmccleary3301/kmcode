import { useLayoutEffect, useRef, useState } from "react";
import {
  createStreamingRevealController,
  holdIncompleteMarkdownTail,
  streamingPrefix,
  REVEAL_INTERVAL_MS,
} from "@t3tools/client-runtime/streaming-reveal";
import { ARRIVE_MS, MAX_ROW_DELAY_MS } from "./motion";

interface StreamingRevealOptions {
  readonly streaming: boolean;
  readonly arriving: boolean;
  readonly plain: boolean;
  readonly speed?: number | undefined;
}

export function useStreamingReveal(target: string, options: StreamingRevealOptions) {
  const { streaming, arriving, speed = 1 } = options;
  const [live] = useState(arriving || streaming);
  const plain = !live || options.plain;
  const ready =
    streaming && !plain ? streamingPrefix(target) : holdIncompleteMarkdownTail(target, streaming);
  const [controller] = useState(createStreamingRevealController);
  const [initial] = useState(arriving && !plain ? "" : ready);
  const [text, setText] = useState(initial);
  const [resolving, setResolving] = useState(arriving && !plain);
  const clock = useRef({ frame: 0, last: 0 });
  if (plain && live && (resolving || text !== ready)) {
    setText(ready);
    setResolving(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Seed restored content before the first frame.
  useLayoutEffect(() => {
    controller.seed(initial);
    const timer = clock.current;
    return () => {
      cancelAnimationFrame(timer.frame);
      timer.frame = 0;
    };
  }, [controller, initial]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Appends change the pace without postponing the next paint.
  useLayoutEffect(() => {
    const timer = clock.current;
    if (plain) {
      cancelAnimationFrame(timer.frame);
      timer.frame = 0;
      controller.seed(ready);
      return;
    }
    const previous = controller.snapshot.text;
    const next = controller.updateTarget(ready, !streaming, speed);
    if (timer.frame || (next.complete && next.text === previous)) return;
    timer.last = performance.now() - controller.nextTickMs;
    const tick = (now: number) => {
      const elapsed = now - timer.last;
      if (elapsed >= controller.nextTickMs - 1) {
        timer.last = now;
        const snapshot = controller.tick(Math.min(elapsed, REVEAL_INTERVAL_MS * 1.5));
        setResolving(true);
        setText(snapshot.text);
        if (snapshot.complete) {
          timer.frame = 0;
          return;
        }
      }
      timer.frame = requestAnimationFrame(tick);
    };
    timer.frame = requestAnimationFrame(tick);
  }, [controller, plain, ready, speed, streaming]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Finalizing a block replaces its spans. Let the last fade finish first.
  useLayoutEffect(() => {
    if (streaming || !resolving || text !== ready) return;
    const timer = window.setTimeout(
      () => setResolving(false),
      ARRIVE_MS + MAX_ROW_DELAY_MS + REVEAL_INTERVAL_MS,
    );
    return () => window.clearTimeout(timer);
  }, [ready, resolving, streaming, text]);

  return {
    text: plain ? ready : text,
    isStreaming: streaming || (!plain && (resolving || text !== ready)),
    streamWordFade: !plain && resolving,
  };
}
