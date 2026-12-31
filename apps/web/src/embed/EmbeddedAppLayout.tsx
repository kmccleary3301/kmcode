import { useMatches, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { type CSSProperties, type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

import { registerAppShellCommands } from "../components/AppSidebarLayout";
import { BackgroundThreadAnnouncer } from "../components/BackgroundThreadAnnouncer";
import { LegacySidebar } from "../components/LegacySidebar";
import { RecentThreadSwitcher } from "../components/recentThreads/RecentThreadSwitcher";
import ThreadSidebar from "../components/Sidebar";
import type { SidebarRouteReveal } from "../components/sidebar/routeReveal";
import { Sidebar, SidebarProvider } from "../components/ui/sidebar";
import { useLegacySidebarEnabled } from "../hooks/useSettings";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import {
  PanelAnimationSuppressionProvider,
  usePanelAnimationSettings,
  usePanelNavigationSuppression,
} from "../panelAnimations";
import type { EmbedHost } from "./host";
import { EmbeddedPage } from "./page";
import { EmbeddedSettings } from "./settings";

/**
 * `AppSidebarLayout` for a page that places the thread list and the main view itself. The page
 * sizes both, so neither has a resize handle or a toggle.
 */
export function EmbeddedAppLayout({
  host,
  children,
}: {
  readonly host: EmbedHost;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const router = useRouter();
  const [routeReveal] = useState<SidebarRouteReveal>(() => ({
    observedKey: null,
    pendingKey: null,
  }));
  const { active, durationMs } = usePanelAnimationSettings();
  const renderedPathname = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? "" });
  const suppressed = usePanelNavigationSuppression(renderedPathname, active);
  const legacySidebarEnabled = useLegacySidebarEnabled();
  const [commandsRef] = useState(
    () => (node: HTMLDivElement | null) =>
      node === null ? undefined : registerAppShellCommands(router, node),
  );
  const wrapper = {
    className: "group/sidebar-wrapper flex size-full min-h-0 min-w-0",
    "data-panel-animations": active && !suppressed ? "true" : "false",
    "data-sidebar-state": "expanded",
    "data-slot": "sidebar-wrapper",
    "data-t3-app": "",
    "data-t3-surface": "app-shell",
    style: {
      "--panel-animation-duration": `${durationMs}ms`,
      "--sidebar-width": "100%",
    } as CSSProperties,
  };

  return (
    <PanelAnimationSuppressionProvider value={suppressed}>
      <SidebarProvider className="contents!">
        {createPortal(
          <div {...wrapper}>
            <Sidebar
              collapsible="none"
              data-app-sidebar=""
              data-t3-surface="sidebar"
              {...workspaceAreaProps("sidebar", 0, gt`Threads`)}
              role="navigation"
              aria-label={gt`Threads`}
            >
              {legacySidebarEnabled ? (
                <LegacySidebar routeReveal={routeReveal} />
              ) : (
                <ThreadSidebar routeReveal={routeReveal} />
              )}
            </Sidebar>
          </div>,
          host.sidebar,
        )}
        {createPortal(<div {...wrapper}>{children}</div>, host.main)}
        <EmbeddedSettings host={host} />
        <EmbeddedPage />
        <BackgroundThreadAnnouncer />
        <RecentThreadSwitcher />
        <div hidden ref={commandsRef} />
      </SidebarProvider>
    </PanelAnimationSuppressionProvider>
  );
}
