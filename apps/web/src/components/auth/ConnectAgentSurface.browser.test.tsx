import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { __setPrimaryHttpRunnerForTests } from "../../lib/runtime";
import { ConnectAgentSurface } from "./ConnectAgentSurface";

// Browser tests run inside the runner's frame, as the app does inside a page that embeds it.
it("refuses agent sign-ins inside a frame without asking the server", async () => {
  expect(window.top).not.toBe(window.self);
  const request = vi.fn(() => Promise.reject(new Error("unexpected request")));
  __setPrimaryHttpRunnerForTests(request);
  await using screen = await render(<ConnectAgentSurface />);

  await expect.element(screen.getByText("Open this page in its own window")).toBeVisible();
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  expect(request).not.toHaveBeenCalled();
  __setPrimaryHttpRunnerForTests();
});
