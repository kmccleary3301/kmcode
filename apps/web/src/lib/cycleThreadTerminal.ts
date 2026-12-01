import type { ScopedThreadRef } from "@t3tools/contracts";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import type { TerminalFocusOwner } from "./terminalFocus";

export function cycleThreadTerminal(
  threadRef: ScopedThreadRef,
  owner: TerminalFocusOwner,
  direction: "previous" | "next",
): boolean {
  const drawer = useTerminalUiStateStore.getState();
  const panels = useRightPanelStore.getState();
  const drawerState = selectThreadTerminalUiState(drawer.terminalUiStateByThreadKey, threadRef);
  const panelState = selectThreadRightPanelState(panels.byThreadKey, threadRef);
  const activeSurface = panelState.surfaces.find(
    (surface) => surface.id === panelState.activeSurfaceId,
  );
  const terminalOrder = new Map(
    drawerState.terminalIds.map((terminalId, index) => [terminalId, index] as const),
  );
  const groupRank = (terminalIds: readonly string[]) =>
    Math.min(...terminalIds.map((terminalId) => terminalOrder.get(terminalId) ?? Infinity));
  const terminalIds =
    owner === "drawer"
      ? drawerState.terminalGroups
          .toSorted((left, right) => groupRank(left.terminalIds) - groupRank(right.terminalIds))
          .flatMap((group) => group.terminalIds)
      : panelState.surfaces.flatMap((surface) =>
          surface.kind === "terminal" ? surface.terminalIds : [],
        );
  const activeTerminalId =
    owner === "drawer"
      ? drawerState.activeTerminalId
      : activeSurface?.kind === "terminal"
        ? activeSurface.activeTerminalId
        : null;
  if (
    (owner === "drawer" ? !drawerState.terminalOpen : !panelState.isOpen) ||
    terminalIds.length < 2 ||
    activeTerminalId === null
  ) {
    return false;
  }

  const currentIndex = terminalIds.indexOf(activeTerminalId);
  if (currentIndex < 0) return false;
  const offset = direction === "next" ? 1 : -1;
  const terminalId = terminalIds[(currentIndex + offset + terminalIds.length) % terminalIds.length];
  if (terminalId === undefined || terminalId === activeTerminalId) return false;

  if (owner === "drawer") {
    drawer.setActiveTerminal(threadRef, terminalId);
  } else {
    const surface = panelState.surfaces.find(
      (candidate) => candidate.kind === "terminal" && candidate.terminalIds.includes(terminalId),
    );
    if (!surface || surface.kind !== "terminal") return false;
    panels.activateTerminal(threadRef, surface.id, terminalId);
  }
  return true;
}
