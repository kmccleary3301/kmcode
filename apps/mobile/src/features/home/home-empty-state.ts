import * as Workspace from "@t3tools/client-runtime/state/workspace";

import { mFallback } from "gt-react-native";
import type { WorkspaceState } from "../../state/workspaceModel";

export type { HomeEmptyState } from "@t3tools/client-runtime/state/workspace";

export function deriveHomeEmptyState(
  catalogState: WorkspaceState,
  projectCount: number,
  resolve = mFallback,
) {
  return Workspace.deriveHomeEmptyState(catalogState, projectCount, resolve);
}
