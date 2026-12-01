import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, expect, it } from "vite-plus/test";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { cycleThreadTerminal } from "./cycleThreadTerminal";

function threadRef(environmentId: string, threadId: string) {
  return scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId));
}

beforeEach(() => {
  useTerminalUiStateStore.setState({
    terminalUiStateByThreadKey: {},
    suppressedTerminalIdsByThreadKey: {},
  });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

it("cycles drawer groups and split panes in display order, wraps, and no-ops when unavailable", () => {
  const ref = threadRef("local", "cycle-drawer");
  const drawer = useTerminalUiStateStore.getState();
  drawer.newTerminal(ref, "a");
  drawer.newTerminal(ref, "b");
  drawer.setActiveTerminal(ref, "a");
  drawer.splitTerminal(ref, "c");
  drawer.newTerminal(ref, "z");
  drawer.reconcileTerminalIds(ref, ["z", "c", "b", "a"]);
  drawer.setActiveTerminal(ref, "a");

  for (const expected of ["c", "b", "z", "a"]) {
    expect(cycleThreadTerminal(ref, "drawer", "next")).toBe(true);
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        ref,
      ).activeTerminalId,
    ).toBe(expected);
  }
  expect(cycleThreadTerminal(ref, "drawer", "previous")).toBe(true);
  expect(
    selectThreadTerminalUiState(useTerminalUiStateStore.getState().terminalUiStateByThreadKey, ref)
      .activeTerminalId,
  ).toBe("z");

  const oneTerminalRef = threadRef("local", "one-terminal");
  useTerminalUiStateStore.getState().newTerminal(oneTerminalRef, "only");
  expect(cycleThreadTerminal(oneTerminalRef, "drawer", "next")).toBe(false);

  drawer.setTerminalOpen(ref, false);
  expect(cycleThreadTerminal(ref, "drawer", "next")).toBe(false);
  expect(cycleThreadTerminal(threadRef("remote", ref.threadId), "drawer", "next")).toBe(false);
});

it("cycles right-panel terminal surfaces and splits without changing the drawer", () => {
  const ref = threadRef("local", "cycle-panel");
  const drawer = useTerminalUiStateStore.getState();
  drawer.newTerminal(ref, "drawer");
  const panels = useRightPanelStore.getState();
  panels.openTerminal(ref, "a");
  const firstSurface = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    ref,
  ).activeSurfaceId;
  if (firstSurface === null)
    throw new Error("Opening a terminal did not activate its panel surface.");
  panels.splitTerminal(ref, firstSurface, "b");
  panels.openFile(ref, "notes.md");
  expect(cycleThreadTerminal(ref, "right-panel", "next")).toBe(false);
  panels.openTerminal(ref, "c");

  for (const [direction, expected] of [
    ["next", "a"],
    ["previous", "c"],
    ["previous", "b"],
  ] as const) {
    expect(cycleThreadTerminal(ref, "right-panel", direction)).toBe(true);
    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
    const active = state.surfaces.find((surface) => surface.id === state.activeSurfaceId);
    expect(active).toMatchObject({ kind: "terminal", activeTerminalId: expected });
  }

  expect(
    selectThreadTerminalUiState(useTerminalUiStateStore.getState().terminalUiStateByThreadKey, ref)
      .activeTerminalId,
  ).toBe("drawer");
  panels.closeAllSurfaces(ref);
  expect(cycleThreadTerminal(ref, "right-panel", "next")).toBe(false);
});
