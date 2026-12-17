import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { BrowserSettingsPanel } from "./IntegrationsSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { ToolsSettingsPanel } from "./ToolsSettingsPanel";

it("keeps MCP settings discoverable from the former Integrations page without a connected environment", async () => {
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <BrowserSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/browser" },
  );
  await screen.getByRole("link", { name: "Open Tools" }).click();
  await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/tools");
  await screen.rerender(
    <SettingsScopeProvider singleEnvironment search={{}} onChange={() => {}}>
      <ToolsSettingsPanel />
    </SettingsScopeProvider>,
  );
  await expect
    .element(screen.getByText("Choose a connected environment to configure its MCP servers."))
    .toBeVisible();
});
