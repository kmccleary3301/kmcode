import { Outlet, createFileRoute, redirect, useMatches } from "@tanstack/react-router";

import { useState } from "react";
import { T } from "gt-react";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { ThreadRouteView } from "../components/ThreadRouteView";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { isAppModalPage, isSidebarUtilityPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { useIsSettingsRouter } from "../embed/settings";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";

function ChatRoute() {
  return useIsSettingsRouter() ? <Outlet /> : <ChatRouteLayout />;
}

function ChatRouteLayout() {
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const pathname = useMatches({
    select: (matches) => {
      const path = matches.at(-1)?.pathname;
      return path && isSidebarUtilityPage(path) ? path : null;
    },
  });
  const [underlay, setUnderlay] = useState(pathname);
  if (!modalOpen && pathname !== underlay) setUnderlay(pathname);
  return (
    <div className="contents" data-t3-surface="route-chat">
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" inert>
          <WorkspacePageHeader>
            {underlay === "/issues" ? (
              <T context="page title, list of issues">Issues</T>
            ) : underlay === "/pull-requests" ? (
              <T>Pull requests</T>
            ) : underlay === "/workflows" ? (
              <T>Workflows</T>
            ) : null}
          </WorkspacePageHeader>
          <div aria-hidden className="mx-auto w-full max-w-6xl space-y-4 px-6 pt-6">
            <div className="h-8 rounded-md border" />
            <div className="h-2 w-1/3 rounded bg-muted" />
            <div className="h-2 w-2/3 rounded bg-muted" />
          </div>
        </SidebarInset>
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen} />
    </div>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({
        to: "/pair",
        replace: true,
        state: { pairReturnTo: location.href },
      });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRoute,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
