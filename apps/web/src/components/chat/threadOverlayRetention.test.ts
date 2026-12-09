import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { openThreadHandoffDialog, threadHandoffDialogThreadAtom } from "~/state/threadHandoff";
import {
  closeThreadWorkspaceDialog,
  openThreadWorkspaceDialog,
  threadWorkspaceDialogAtom,
} from "~/state/threadWorkspace";
import { retainThreadOverlaysForThread } from "./threadOverlayRetention";

afterEach(() => appAtomRegistry.reset());

it("closes the handoff and workspace dialogs when navigation leaves their thread", () => {
  const threadA = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread-a"),
  };
  const threadB = { ...threadA, threadId: ThreadId.make("thread-b") };
  openThreadHandoffDialog(threadA);
  openThreadWorkspaceDialog(threadA, "project");

  retainThreadOverlaysForThread(scopedThreadKey(threadA));
  expect(appAtomRegistry.get(threadHandoffDialogThreadAtom)).toEqual(threadA);
  expect(appAtomRegistry.get(threadWorkspaceDialogAtom)).toEqual({
    thread: threadA,
    mode: "project",
  });

  retainThreadOverlaysForThread(scopedThreadKey(threadB));
  expect(appAtomRegistry.get(threadHandoffDialogThreadAtom)).toBeNull();
  expect(appAtomRegistry.get(threadWorkspaceDialogAtom)).toBeNull();
});

it("spares a newer workspace dialog when a previous request finishes", () => {
  const threadA = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread-a"),
  };
  const threadB = { ...threadA, threadId: ThreadId.make("thread-b") };
  openThreadWorkspaceDialog(threadA, "project");
  const firstRequest = appAtomRegistry.get(threadWorkspaceDialogAtom)!;

  openThreadWorkspaceDialog(threadB, "project");
  closeThreadWorkspaceDialog(firstRequest);
  expect(appAtomRegistry.get(threadWorkspaceDialogAtom)).toEqual({
    thread: threadB,
    mode: "project",
  });

  const secondRequest = appAtomRegistry.get(threadWorkspaceDialogAtom)!;
  closeThreadWorkspaceDialog(secondRequest);
  expect(appAtomRegistry.get(threadWorkspaceDialogAtom)).toBeNull();
});
