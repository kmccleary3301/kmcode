import "../../index.css";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter, SidebarChromeHeader } from "./SidebarChrome";

it("fits the KM wordmark, Code and Kyle in one titlebar link", async () => {
  const { innerWidth, innerHeight } = window;
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
  await page.viewport(1024, 768);
  await using screen = await render(
    <SharedTooltipProvider>
      <SidebarProvider>
        <div className="w-64">
          <SidebarChromeHeader isElectron={false} />
          <SidebarChromeFooter isElectron={false} />
        </div>
      </SidebarProvider>
    </SharedTooltipProvider>,
  );
  const home = screen.getByRole("link", { name: "Go to threads" });
  await expect.element(home).toBeVisible();
  const bounds = home.element().getBoundingClientRect();
  const mascot = home.getByRole("img", { name: "Kyle" }).element();
  expect(bounds.height).toBe(28);
  expect(home.element().querySelector("svg")?.getBoundingClientRect().height).toBe(11);
  expect(mascot.getBoundingClientRect().height).toBe(18);
  expect(mascot.getBoundingClientRect().right).toBeLessThanOrEqual(bounds.right);
  await expect.element(home.getByText("Code")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Settings" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Usage" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Workflows/ })).not.toBeInTheDocument();
});
