import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { openThreadHandoffDialog, threadHandoffDialogThreadAtom } from "~/state/threadHandoff";
import { retainThreadOverlaysForThread } from "./threadOverlayRetention";

afterEach(() => appAtomRegistry.reset());

it("closes a thread handoff dialog when navigation leaves its thread", () => {
  const threadA = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread-a"),
  };
  const threadB = { ...threadA, threadId: ThreadId.make("thread-b") };
  openThreadHandoffDialog(threadA);

  retainThreadOverlaysForThread(scopedThreadKey(threadA));
  expect(appAtomRegistry.get(threadHandoffDialogThreadAtom)).toEqual(threadA);

  retainThreadOverlaysForThread(scopedThreadKey(threadB));
  expect(appAtomRegistry.get(threadHandoffDialogThreadAtom)).toBeNull();
});
