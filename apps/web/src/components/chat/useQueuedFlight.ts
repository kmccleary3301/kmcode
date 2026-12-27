import { useLayoutEffect, useRef } from "react";

import { settlePrompt } from "./promptMotion";

export interface QueuedFlight {
  readonly id: string;
  readonly cancel: () => void;
}

/**
 * The queued message on its way into the transcript. The queue goes away with its last card, so
 * the thread's view owns the way of that card. `queued` says whether the queue still shows.
 */
export function useQueuedFlight(threadId: string | undefined, queued: boolean) {
  const flight = useRef<QueuedFlight | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds the rows before the paint in which the last card leaves.
  useLayoutEffect(() => {
    if (!queued && flight.current) settlePrompt(flight.current.id);
  }, [queued]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A card of one thread must not fly over the next.
  useLayoutEffect(
    () => () => {
      flight.current?.cancel();
      flight.current = undefined;
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A flight belongs to the thread it started in.
    [threadId],
  );
  return flight;
}
