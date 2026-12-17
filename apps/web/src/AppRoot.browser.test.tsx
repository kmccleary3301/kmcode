import { createMemoryHistory } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../test/render";
import { AppRoot } from "./AppRoot";
import { getRouter } from "./router";

it.each([
  ["safe", "Custom appearance is disabled for this tab."],
  ["reset", "Reset removes saved appearance customizations after confirmation"],
] as const)(
  "opens %s appearance recovery without loading the app shell",
  async (action, message) => {
    const originalUrl = window.location.href;
    const url = new URL(originalUrl);
    url.searchParams.set("t3-appearance", action);
    using _confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    window.history.replaceState(window.history.state, "", url);
    try {
      const router = getRouter(createMemoryHistory());
      await using screen = await render(<AppRoot router={router} />, { router: false });
      const recovery = screen.container.querySelector(
        '[data-t3-app][data-t3-surface="route-appearance-recovery"]',
      );
      expect(recovery?.textContent).toContain(message);
      await expect
        .element(screen.getByRole("button", { name: "Leave recovery and reload" }))
        .toBeVisible();
      expect(screen.container.querySelector('[data-t3-surface="app-shell"]')).toBeNull();
    } finally {
      window.history.replaceState(window.history.state, "", originalUrl);
    }
  },
);
