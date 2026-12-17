import type { ComposerPathSearchTarget } from "@t3tools/client-runtime/state/threads";

import type { MessageResolver } from "../i18n/messages";
import { useComposerPathSearch as useComposerPathSearchQuery } from "../state/queries";

export function useComposerPathSearch(target: ComposerPathSearchTarget, resolve?: MessageResolver) {
  const state = useComposerPathSearchQuery(target, resolve);
  const entries = state.entries.map((entry) => ({ path: entry.path, kind: entry.kind }));
  return { ...state, entries };
}
