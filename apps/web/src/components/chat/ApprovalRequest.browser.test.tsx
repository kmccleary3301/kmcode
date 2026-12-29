import { RuntimeRequestId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import type { PendingApproval } from "../../session-logic";
import { ApprovalRequest } from "./ApprovalRequest";

const renderRequest = (approval: Partial<PendingApproval>, from?: string) =>
  render(
    <ApprovalRequest
      approval={{
        requestId: RuntimeRequestId.make("approval"),
        requestKind: "command",
        createdAt: "2026-07-18T00:00:00.000Z",
        responseCapability: "live",
        ...approval,
      }}
      from={from}
      actions={<button type="button">Approve</button>}
    />,
  );

it("reads a tool's JSON as the command it runs, with every other argument", async () => {
  const args = { command: 'cd app\necho "hi" | rm -rf old', timeout: 300 };
  await using screen = await renderRequest(
    { title: "Allow bash?", detail: JSON.stringify(args, null, 2) },
    "Compile task",
  );
  expect(screen.container.textContent).toContain('cd app\necho "hi" | rm -rf old');
  expect(screen.container.textContent).toContain("Run a command");
  expect(screen.container.textContent).toContain("Compile task");
  expect(screen.container.textContent).toContain("timeout 300");
  expect(screen.container.textContent).not.toContain('"command"');
});

it("lists the arguments of a tool it does not know", async () => {
  await using screen = await renderRequest({
    title: "Allow deploy?",
    detail: JSON.stringify({ target: "prod", regions: ["us", "eu"] }, null, 2),
  });
  expect(screen.container.textContent).toContain("Use deploy");
  expect(screen.container.textContent).toContain('regions["us","eu"]');
});

it("names the request when the provider sends no detail", async () => {
  await using screen = await renderRequest({ requestKind: "file-read", detail: "" });
  await expect.element(screen.getByRole("group", { name: "File read approval" })).toBeVisible();
  expect(screen.container.textContent).toContain("Read a file");
});

it("shows the app, the reason and why it asks", async () => {
  await using screen = await renderRequest({
    requestKind: "mcp-elicitation",
    appName: "Safari",
    detail: "Allow ChatGPT to use Safari?",
    reason: "This command matched an ask rule.",
    fullAccessOverride: "ask_rule",
  });
  expect(screen.container.textContent).toContain("Safari");
  expect(screen.container.textContent).toContain("Allow ChatGPT to use Safari?");
  expect(screen.container.textContent).toContain("This command matched an ask rule.");
  expect(screen.container.textContent).toContain("Why am I being asked this?");
});

it("offers no answers once the provider can no longer take one", async () => {
  await using screen = await renderRequest({ detail: "ls", responseCapability: "not_resumable" });
  expect(screen.container.textContent).toContain("Provider process is gone.");
  expect(screen.container.textContent).not.toContain("Approve");
});
