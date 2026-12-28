import { Component } from "react";
import { promotePrompt } from "./promptMotion";
import { presentHeldRows } from "./timelineArrival";
import type { useQueuedFlight } from "./useQueuedFlight";

interface QueuedDepartureProps {
  readonly threadId: string | undefined;
  /** The messages waiting in the queue. */
  readonly queued: readonly string[];
  /** The message the turn under way answers. */
  readonly started: string | undefined;
  /** Whether the reader stays at the end. Anyone further up is left where they are. */
  readonly following: boolean;
  readonly viewport: () => HTMLElement | null;
  readonly flightRef: ReturnType<typeof useQueuedFlight>;
}

/**
 * Sends a queued card on its way when its turn starts without a press on Send now. That is known
 * only with the commit that takes the card away, so it leaves from the page as it was before.
 */
export class QueuedDeparture extends Component<QueuedDepartureProps> {
  override getSnapshotBeforeUpdate(previous: QueuedDepartureProps) {
    const { threadId, queued, started: id, following, viewport, flightRef } = this.props;
    if (
      !id ||
      !following ||
      previous.threadId !== threadId ||
      !previous.queued.includes(id) ||
      queued.includes(id) ||
      flightRef.current?.id === id
    )
      return false;
    const card = viewport()?.querySelector<HTMLElement>(
      `[data-queued-message-id="${CSS.escape(id)}"]`,
    );
    const cancel = card ? promotePrompt(card, id) : undefined;
    if (!cancel) return false;
    flightRef.current = { id, cancel };
    return true;
  }
  override componentDidUpdate(_previous: QueuedDepartureProps, _state: unknown, left: boolean) {
    if (left) presentHeldRows();
  }
  override render() {
    return null;
  }
}
