import { useEffect, useRef, useState } from "react";

import {
  createStreamingRevealController,
  holdIncompleteMarkdownTail,
  REVEAL_INTERVAL_MS,
  type StreamingRevealController,
  type StreamingRevealSnapshot,
} from "@t3tools/client-runtime/streaming-reveal";

interface StreamingRevealOptions {
  readonly identity: string;
  readonly streaming: boolean;
  readonly boundaryKey?: string;
  readonly reducedMotion?: boolean;
}

export function useStreamingReveal(target: string, options: StreamingRevealOptions): string {
  const [controller] = useState<StreamingRevealController>(createStreamingRevealController);
  const revealTarget = holdIncompleteMarkdownTail(target, options.streaming);
  const identityRef = useRef<string | null>(null);
  const boundaryRef = useRef(options.boundaryKey);
  const frameRef = useRef<number | null>(null);
  const [state, setState] = useState({
    identity: options.identity,
    boundaryKey: options.boundaryKey,
    snapshot: { text: revealTarget, complete: true },
  });

  // This effect synchronizes revealed text with the external animation-frame clock.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes snapshots from the reveal animation loop
  useEffect(() => {
    const identityChanged = identityRef.current !== options.identity;
    const boundaryChanged = boundaryRef.current !== options.boundaryKey;
    identityRef.current = options.identity;
    boundaryRef.current = options.boundaryKey;
    const publish = (snapshot: StreamingRevealSnapshot) => {
      const visibleSnapshot = {
        ...snapshot,
        text: holdIncompleteMarkdownTail(snapshot.text, options.streaming),
      };
      setState((previous) =>
        previous.identity === options.identity &&
        previous.boundaryKey === options.boundaryKey &&
        previous.snapshot.text === visibleSnapshot.text &&
        previous.snapshot.complete === visibleSnapshot.complete
          ? previous
          : {
              identity: options.identity,
              boundaryKey: options.boundaryKey,
              snapshot: visibleSnapshot,
            },
      );
    };
    if (identityChanged) controller.reset();
    controller.updateTarget(revealTarget);
    if (identityChanged || boundaryChanged || options.reducedMotion || !options.streaming) {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      publish(controller.complete(revealTarget));
      return;
    }
    publish(controller.snapshot);
    // Growing targets update the controller without postponing an already scheduled tick.
    if (frameRef.current !== null || controller.snapshot.complete) return;
    let lastTick = performance.now();
    const tick = (timestamp: number) => {
      frameRef.current = null;
      const elapsed = timestamp - lastTick;
      if (elapsed >= REVEAL_INTERVAL_MS) {
        lastTick = timestamp - (elapsed % REVEAL_INTERVAL_MS);
        const next = controller.tick();
        publish(next);
        if (next.complete) return;
      }
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
  }, [
    controller,
    options.boundaryKey,
    options.identity,
    options.reducedMotion,
    options.streaming,
    revealTarget,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the external animation frame and controller on unmount
  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      controller.cancel();
    },
    [controller],
  );

  return state.identity !== options.identity ||
    state.boundaryKey !== options.boundaryKey ||
    !options.streaming ||
    options.reducedMotion
    ? revealTarget
    : state.snapshot.text;
}
