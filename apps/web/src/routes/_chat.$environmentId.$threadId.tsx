import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { peekRememberedThreadTimeline } from "../components/ChatView.logic";
import { createFileRoute, type ParsedLocation } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { pageRequest } from "../lib/pageTransitions";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadStateAtom } from "../state/threads";
import { resolveThreadRouteRef } from "../threadRoutes";

// A key marks the row it chose at once, so the page can take longer to follow than it can under
// a pointer.
const CLICK_HOLD_MS = 150;
const KEY_HOLD_MS = 400;

/** Steps the navigation being held aside for a newer one. */
let standAside: (() => void) | undefined;
/** Navigations a newer one replaced. The router shows its newest page as soon as any of them
 * finishes, loaded or not, so they finish together with the newest. */
const replaced = new Set<() => void>();
const finishReplaced = () => {
  for (const finish of replaced) finish();
  replaced.clear();
};

/** Keeps the committed workspace intact while the same detail subscription used by ChatView warms
 * up. A newer navigation or the deadline ends it. */
function holdForThread(
  params: { environmentId: string; threadId: string },
  location: ParsedLocation,
): Promise<void> | undefined {
  const request = pageRequest(document, location.pathname, location.state.__TSR_key);
  if (!request && !document.querySelector('[data-thread-page="server"]')) return;
  const remaining = request ? CLICK_HOLD_MS - (performance.now() - request.started) : KEY_HOLD_MS;
  const ref = resolveThreadRouteRef(params);
  if (remaining <= 0 || !ref || peekRememberedThreadTimeline(scopedThreadKey(ref))) return;
  const atom = environmentThreadStateAtom(ref.environmentId, ref.threadId);
  const ready = () => {
    const result = appAtomRegistry.get(atom);
    return (
      AsyncResult.isSuccess(result) &&
      (Option.isSome(result.value.data) ||
        Option.isSome(result.value.error) ||
        result.value.status === "deleted")
    );
  };
  if (ready()) return;
  return new Promise<void>((resolve) => {
    const stop = () => {
      clearTimeout(timer);
      release();
      standAside = undefined;
    };
    const finish = () => {
      stop();
      finishReplaced();
      resolve();
    };
    const timer = setTimeout(finish, remaining);
    const release = appAtomRegistry.subscribe(atom, () => {
      if (ready()) finish();
    });
    standAside = () => {
      stop();
      replaced.add(resolve);
    };
    if (ready()) finish();
  });
}

export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  beforeLoad: ({ params, location, preload }) => {
    if (preload || typeof document === "undefined") return;
    standAside?.();
    const held = holdForThread(params, location);
    if (!held) finishReplaced();
    return held;
  },
});
