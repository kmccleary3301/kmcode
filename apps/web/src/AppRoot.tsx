import { RouterProvider } from "@tanstack/react-router";
import { T } from "gt-react";
import { ElectronBrowserHost } from "./browser/ElectronBrowserHost";
import { QuitHoldOverlay } from "./components/QuitHoldOverlay";

import { PortForwardingCoordinator } from "./components/ports/PortForwardingCoordinator";
import { AppearanceCustomizationManager } from "./components/settings/AppearanceCustomizationManager";
import { Button } from "./components/ui/button";
import { I18nProvider } from "./i18n/I18nProvider";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";

function leaveAppearanceRecovery() {
  const url = new URL(window.location.href);
  url.searchParams.delete("t3-appearance");
  window.location.replace(url);
}

function BrowserAppearanceRecoverySurface({ action }: { readonly action: "safe" | "reset" }) {
  return (
    <main
      data-t3-app
      data-t3-surface="route-appearance-recovery"
      className="scrollbar-gutter-both h-full overflow-auto bg-background text-foreground"
    >
      <div className="mx-auto max-w-4xl space-y-6 p-6">
        <h1 className="text-2xl font-semibold">
          <T>Appearance recovery</T>
        </h1>
        <p>
          {action === "safe" ? (
            <T>
              Custom appearance is disabled for this tab. Disable or delete the package or snippet
              that caused the failure, then reload the app.
            </T>
          ) : (
            <T>
              Reset removes saved appearance customizations after confirmation and keeps a recovery
              copy where the platform supports it.
            </T>
          )}
        </p>
        <AppearanceCustomizationManager />
        <Button type="button" variant="outline" onClick={leaveAppearanceRecovery}>
          <T>Leave recovery and reload</T>
        </Button>
      </div>
    </main>
  );
}

// Keep webviews outside the router but inside its atom registry so route changes preserve them.
export function AppRoot({ router }: { readonly router: AppRouter }) {
  const action =
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("t3-appearance");
  if (action === "safe" || action === "reset") {
    return (
      <I18nProvider>
        <BrowserAppearanceRecoverySurface action={action} />
      </I18nProvider>
    );
  }
  return (
    <I18nProvider>
      <AppAtomRegistryProvider>
        <RouterProvider router={router} />
        <ElectronBrowserHost />
        <QuitHoldOverlay />
        <PortForwardingCoordinator />
      </AppAtomRegistryProvider>
    </I18nProvider>
  );
}
