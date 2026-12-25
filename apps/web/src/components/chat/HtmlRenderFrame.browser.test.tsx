import { EnvironmentId } from "@t3tools/contracts";
import { T3_CODE_LIGHT_THEME_COLORS } from "@t3tools/shared/themePalettes";
import { htmlRenderTheme, injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

const fixture = vi.hoisted(() => ({ html: "" }));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The iframe needs a deterministic data URL without a connected asset server.
vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success" as const,
    url: `data:text/html,${encodeURIComponent(fixture.html)}`,
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The test does not mount a server connection for the asset refresh hook.
vi.mock(import("~/assets/assetUrls"), () => ({
  useAssetUrlRefresh: () => async () => `data:text/html,${encodeURIComponent(fixture.html)}`,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The iframe theme must stay deterministic while its styling toggle is exercised.
vi.mock(import("~/hooks/useHtmlRenderTheme"), () => ({
  useHtmlRenderTheme: () => htmlRenderTheme(T3_CODE_LIGHT_THEME_COLORS, "light"),
}));

import { HtmlRenderFrame } from "./HtmlRenderFrame";

const reference = {
  attachmentId: "appearance-toggle-browser-test",
  title: "Appearance test",
  height: 120,
} as const;
const environmentId = EnvironmentId.make("environment");
it("keeps enhanced styling opt-in, shares expanded toggles, and restores it after remount", async () => {
  fixture.html =
    injectHtmlRenderBootstrap(`<div id="panels" style="display:grid;width:300px;grid-template-columns:1fr 1fr">
    <section><h2>One</h2><span style="font-size:10px">Small</span></section>
    <section><h2>Two</h2><input value="Draft"></section>
  </div><script>
    const panels = document.querySelector('#panels');
    new ResizeObserver(() => parent.postMessage({
      method: 'test/panel-layout',
      columns: getComputedStyle(panels).gridTemplateColumns.split(' ').length,
      size: getComputedStyle(panels.querySelector('span')).fontSize
    }, '*')).observe(panels);
  </script>`);
  let layout: unknown;
  const receive = (event: MessageEvent) => {
    if (event.data?.method === "test/panel-layout") {
      layout = [event.data.columns, event.data.size];
    }
  };
  window.addEventListener("message", receive);
  try {
    const element = () => (
      <HtmlRenderFrame environmentId={environmentId} htmlRender={reference} threadRef={undefined} />
    );
    await using screen = await render(element());
    const inlineFrame = screen.getByTitle("Appearance test").element();
    const appearanceButton = screen.getByRole("button", { name: "Enable enhanced styling" });
    await expect.element(appearanceButton).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => layout).toEqual([2, "10px"]);

    await appearanceButton.click();
    const disableButton = screen.getByRole("button", { name: "Disable enhanced styling" });
    await expect.element(disableButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTitle("Appearance test").element()).toBe(inlineFrame);
    await expect.poll(() => layout).toEqual([1, "12px"]);

    await screen.getByRole("button", { name: "Open full screen" }).click();
    const dialog = screen.getByRole("dialog");
    const expandedToggle = dialog.getByRole("button", { name: "Disable enhanced styling" });
    await expect.element(expandedToggle).toHaveAttribute("aria-pressed", "true");
    await expandedToggle.click();
    await expect
      .element(dialog.getByRole("button", { name: "Enable enhanced styling" }))
      .toHaveAttribute("aria-pressed", "false");

    await screen.getByRole("button", { name: "Close" }).click();
    await expect.element(screen.getByTitle("Appearance test")).toBeVisible();
    await screen.rerender(null);
    await screen.rerender(element());
    await expect
      .element(screen.getByRole("button", { name: "Enable enhanced styling" }))
      .toHaveAttribute("aria-pressed", "false");
    await screen.getByRole("button", { name: "Enable enhanced styling" }).click();
    await screen.rerender(null);
    await screen.rerender(element());
    await expect
      .element(screen.getByRole("button", { name: "Disable enhanced styling" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(inlineFrame.isConnected).toBe(false);
  } finally {
    window.removeEventListener("message", receive);
  }
});
