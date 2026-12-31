import * as ThreadOrder from "@t3tools/client-runtime/state/thread-order";

import { mFallback } from "gt-react-native";

export {
  computeThreadMoveAvailability,
  createPendingThreadOrder,
  createThreadMovePlanner,
  reconcilePendingThreadOrder,
  threadDropLifecycle,
  threadOrderAfterMove,
  type OrderRow,
  type PendingThreadOrder,
  type ThreadDragSection,
  type ThreadMoveDestination,
} from "@t3tools/client-runtime/state/thread-order";

export function threadDragAction(
  source: ThreadOrder.ThreadDragSection,
  destination: ThreadOrder.ThreadDragSection,
  resolve = mFallback,
) {
  return ThreadOrder.threadDragAction(source, destination, resolve);
}
