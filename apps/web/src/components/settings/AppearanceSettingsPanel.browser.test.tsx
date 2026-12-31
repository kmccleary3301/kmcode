import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { ThinkingIcon } from "../chat/activityIcons";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { SettingsScopeProvider } from "./SettingsScopeContext";

it("updates the transcript mark when the thinking icon changes and resets to the tilted face", async () => {
  using cleanup = new DisposableStack();
  const previous = getClientSettings();
  cleanup.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({ ...previous, thinkingIcon: "face" });
  await using screen = await render(
    <SettingsScopeProvider deviceOnly search={{}} onChange={() => {}}>
      <ThinkingIcon aria-label="Transcript mark" role="img" />
      <AppearanceSettingsPanel />
    </SettingsScopeProvider>,
  );
  const mark = screen.getByRole("img", { name: "Transcript mark" });
  const pick = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(pick("Thinker, face and hand")).toHaveAttribute("aria-pressed", "true");
  for (const label of [
    "Tilted square face",
    "Skeptical face",
    "Raised eyebrow",
    "Thinker, leaning",
    "Thinker, whole statue",
    "Brain",
    "Thinker, face and hand",
  ]) {
    const option = pick(label);
    const before = mark.element().innerHTML;
    await option.click();
    await expect.element(option).toHaveAttribute("aria-pressed", "true");
    expect(mark.element().innerHTML).not.toBe(before);
  }
  await pick("Reset thinking icon to default").click();
  await expect.element(pick("Tilted square face")).toHaveAttribute("aria-pressed", "true");
});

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
  const gallery = screen.getByTitle("Theme-aware widget examples");
  await expect.element(gallery).toBeVisible();
  await expect.poll(() => gallery.element().clientHeight).toBeGreaterThan(220);
  await screen.getByRole("button", { name: "Run", exact: true }).click();
  const run = screen.getByTitle("Release check").element();
  if (!(run instanceof HTMLIFrameElement)) throw new Error("Missing run frame");
  const readout = () =>
    run.contentDocument?.querySelector(".smx-chart-summary strong")?.textContent;
  await expect.poll(readout).toBe("82 ms");
  const plot = run.contentDocument?.querySelector<SVGSVGElement>('svg[role="slider"]');
  if (!plot) throw new Error("Missing keyboard chart");
  plot.focus();
  const inspect = (key: string) =>
    plot.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  inspect("Home");
  await expect.poll(readout).toBe("144 ms");
  inspect("ArrowRight");
  await expect.poll(readout).toBe("128 ms");
  inspect("End");
  await expect.poll(readout).toBe("82 ms");
  expect(plot.getAttribute("aria-valuetext")).toContain("14:23");
  expect(
    run.contentDocument?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"),
  ).toBe("80");
  await screen.getByText("Forecast", { exact: true }).click();
  const forecast = screen.getByTitle("Interactive forecast");
  await expect.element(forecast).toBeVisible();
  const frame = forecast.element();
  if (!(frame instanceof HTMLIFrameElement)) throw new Error("Missing forecast frame");
  const projected = () =>
    frame.contentDocument?.querySelector(".smx-chart-summary strong")?.textContent;
  await expect.poll(projected).toContain("8,655");
  const rate = frame.contentDocument?.querySelector<HTMLInputElement>(
    'input[aria-label="Monthly growth"]',
  );
  if (!rate) throw new Error("Missing forecast input");
  rate.stepUp();
  rate.dispatchEvent(new Event("input", { bubbles: true }));
  await expect.poll(projected).toContain("9,166");
  await screen.getByText("Math", { exact: true }).click();
  await expect.element(screen.getByText("Compound growth")).toBeVisible();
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
