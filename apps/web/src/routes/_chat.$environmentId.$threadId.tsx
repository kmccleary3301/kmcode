import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { peekRememberedThreadTimeline } from "../components/ChatView.logic";
import { createFileRoute } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { pageRequest } from "../lib/pageTransitions";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadStateAtom } from "../state/threads";
import { resolveThreadRouteRef } from "../threadRoutes";

// Keep the committed workspace intact while the same detail subscription used by
// ChatView warms up. A repeat, an interruption or the deadline releases it immediately.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  beforeLoad: ({ params, location, abortController, preload }) => {
    if (preload || typeof document === "undefined") return;
    const request = pageRequest(document, location.pathname, location.state.__TSR_key);
    if (!request || request.interrupted) return;
    const remaining = 150 - (performance.now() - request.started);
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
    const signal = AbortSignal.any([abortController.signal, request.abort.signal]);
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
