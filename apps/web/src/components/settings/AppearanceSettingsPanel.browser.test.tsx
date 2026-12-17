import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { SettingsScopeProvider } from "./SettingsScopeContext";

it("describes the selected transcript style and enables live step count only for Minimal+", async () => {
  using cleanup = new DisposableStack();
  const previous = getClientSettings();
  cleanup.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({ ...previous, transcriptStyle: "minimal" });
  await using screen = await render(
    <SettingsScopeProvider deviceOnly search={{}} onChange={() => {}}>
      <AppearanceSettingsPanel />
    </SettingsScopeProvider>,
  );
  const steps = screen.getByRole("combobox", { name: "Steps kept open" });
  await expect.element(screen.getByText(/one muted line per step/)).toBeVisible();
  await expect.element(steps).toBeDisabled();
  await screen.getByRole("button", { name: "Minimal+", exact: true }).click();
  await expect
    .element(screen.getByText(/the latest few stay open until work moves on/))
    .toBeVisible();
  await expect.element(steps).toBeEnabled();
  await screen.getByRole("button", { name: "Reset transcript style to default" }).click();
  await expect.element(screen.getByText(/one muted line per step/)).toBeVisible();
  await expect.element(steps).toBeDisabled();
});
