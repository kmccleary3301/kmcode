import type {
  EnvironmentId,
  ScopedThreadRef,
  ThreadWorkspaceDestination,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { openCommandPalette } from "../commandPaletteBus";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { projectEnvironment } from "./projects";
import { serverEnvironment } from "./server";

export const canMoveThreadWorkspaceAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .threadWorkspaceMoves === true &&
      get(projectEnvironment.moveThreadWorkspace.permissionAtom(environmentId)),
  ).pipe(Atom.withLabel(`thread-workspace:available:${environmentId}`)),
);

export interface ThreadWorkspaceDialogRequest {
  readonly thread: ScopedThreadRef;
  readonly mode: "project" | "scratch";
}

export const threadWorkspaceDialogAtom = Atom.make<ThreadWorkspaceDialogRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-workspace:dialog"),
);

export function openThreadWorkspaceDialog(
  thread: ScopedThreadRef,
  mode: ThreadWorkspaceDestination["type"],
) {
  if (mode === "directory" || mode === "project-directory") {
    openCommandPalette({ workspaceFolder: { thread, mode } });
    return;
  }
  appAtomRegistry.set(threadWorkspaceDialogAtom, { thread, mode });
}

/** Closes the dialog only while it still shows `request`, so a late move result spares a newer one. */
export function closeThreadWorkspaceDialog(request: ThreadWorkspaceDialogRequest) {
  if (appAtomRegistry.get(threadWorkspaceDialogAtom) === request) {
    appAtomRegistry.set(threadWorkspaceDialogAtom, null);
  }
}

export function readCanMoveThreadWorkspace(environmentId: EnvironmentId) {
  return appAtomRegistry.get(canMoveThreadWorkspaceAtom(environmentId));
}
