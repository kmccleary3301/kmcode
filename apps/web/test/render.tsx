import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { page } from "vite-plus/test/browser";

type BrowserRole = Parameters<typeof page.getByRole>[0];
type BrowserRoleOptions = Parameters<typeof page.getByRole>[1];
type BrowserText = Parameters<typeof page.getByText>[0];
type BrowserTextOptions = Parameters<typeof page.getByText>[1];

export async function render(element: ReactNode, _options?: { router?: boolean }) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(element));

  return {
    getByRole: (role: BrowserRole, options?: BrowserRoleOptions) => page.getByRole(role, options),
    getByText: (text: BrowserText, options?: BrowserTextOptions) => page.getByText(text, options),
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}
