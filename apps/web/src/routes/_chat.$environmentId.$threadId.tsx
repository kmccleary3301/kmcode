import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { peekRememberedThreadTimeline } from "../components/ChatView.logic";
import { createFileRoute } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { pageRequest } from "../lib/pageTransitions";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadStateAtom } from "../state/threads";
import { resolveThreadRouteRef } from "../threadRoutes";

const WARM_MS = 150;
let warming = 0;

// Keep the committed workspace intact while the same detail subscription used by
// ChatView warms up. A repeat, an interruption or the deadline releases it immediately.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  beforeLoad: ({ params, location, abortController, preload }) => {
    if (preload || typeof document === "undefined") return;
    const request = pageRequest(document, location.pathname, location.state.__TSR_key);
    const now = performance.now();
    // Without a click there has to be a thread on screen to hold. Keys that step through the list
    // show each thread they pass, loaded or not.
    if (
      request
        ? request.interrupted
        : now - warming < WARM_MS || !document.querySelector('[data-thread-page="server"]')
    )
      return;
    const remaining = WARM_MS - (now - (request?.started ?? now));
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
    warming = now;
    const signal = request
      ? AbortSignal.any([abortController.signal, request.abort.signal])
      : abortController.signal;
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        release();
        resolve();
      };
      const timer = setTimeout(finish, remaining);
      const release = appAtomRegistry.subscribe(atom, () => {
        if (ready()) finish();
      });
      signal.addEventListener("abort", finish);
      if (signal.aborted || ready()) finish();
    });
  },
});
