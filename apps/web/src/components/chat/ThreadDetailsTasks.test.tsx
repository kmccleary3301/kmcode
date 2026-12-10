import { NodeId, PlanId, ThreadId } from "@t3tools/contracts";
import type { TaskListPlan } from "../../session-logic";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Switch } from "../ui/switch";

const testState = vi.hoisted(() => ({
  visible: false,
  updateClientSettings: vi.fn(),
}));

vi.mock("../../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { threadDetailsTasksVisible: boolean }) => boolean) =>
    select({ threadDetailsTasksVisible: testState.visible }),
  useUpdateClientSettings: () => testState.updateClientSettings,
}));

import { ThreadDetailsTasks } from "./ThreadDetailsTasks";

const taskPlan: TaskListPlan = {
  id: PlanId.make("plan:thread-details"),
  threadId: ThreadId.make("thread:thread-details"),
  runId: null,
  nodeId: NodeId.make("node:thread-details"),
  status: "active",
  kind: "todo_list",
  steps: [
    {
      id: "step:thread-details",
      text: "Inspect current implementation",
      status: "running",
    },
  ],
};

describe("ThreadDetailsTasks", () => {
  beforeEach(() => {
    testState.visible = false;
    testState.updateClientSettings.mockReset();
  });

  it.each([false, true])("exposes a labeled toggle in compact=%s mode", (compact) => {
    const render = () =>
      renderToStaticMarkup(<ThreadDetailsTasks plan={taskPlan} compact={compact} />);

    const hidden = render();
    expect(hidden).toContain('role="switch"');
    expect(hidden).toContain('aria-label="Agent tasks"');
    expect(hidden).toContain('aria-checked="false"');
    expect(hidden).not.toContain("Inspect current implementation");

    testState.visible = true;
    const visible = render();
    expect(visible).toContain('aria-checked="true"');
    expect(visible).toContain("Inspect current implementation");
  });

  it("writes visibility changes through the client settings updater", async () => {
    let renderer: ReactTestRenderer | undefined;
    await act(async () => {
      renderer = create(<ThreadDetailsTasks plan={taskPlan} compact={false} />);
    });
    if (!renderer) throw new Error("Thread details tasks did not render");

    const toggle = renderer.root.findByType(Switch);
    expect(toggle.props["aria-label"]).toBe("Agent tasks");
    expect(toggle.props.checked).toBe(false);
    await act(async () => toggle.props.onCheckedChange(true));
    expect(testState.updateClientSettings).toHaveBeenCalledWith({
      threadDetailsTasksVisible: true,
    });

    await act(async () => renderer?.unmount());
  });
});
