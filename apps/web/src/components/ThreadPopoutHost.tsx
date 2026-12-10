import { useEffect, Suspense } from "react";
import { createPortal } from "react-dom";

import { ComposerHandleContext } from "../composerHandleContext";
import { useClientSettings } from "../hooks/useSettings";
import { OwnerWindowContext } from "../lib/ownerWindow";
import { useThreadShell } from "../state/entities";
import { closeAllThreadPopouts, useThreadPopoutStore } from "../threadPopoutStore";
import type { ThreadPopout } from "../threadPopoutStore";
import { ConfirmDialogHost } from "./ConfirmDialogHost";
import ChatView from "./ChatView";
import { PortalContainerContext } from "./ui/portal-container";
import { TooltipProvider } from "./ui/tooltip";

export default function ThreadPopoutHost() {
  const popouts = useThreadPopoutStore((state) => state.popouts);
  const enabled = useClientSettings((settings) => settings.threadPopoutWindowsEnabled);

  useEffect(() => {
    if (!enabled) closeAllThreadPopouts();
  }, [enabled]);
  useEffect(() => () => closeAllThreadPopouts(), []);

  if (!enabled) return null;
  return (
    <>
      {popouts.map((popout) => (
        <ThreadPopoutWindow key={popout.key} popout={popout} />
      ))}
    </>
  );
}

function ThreadPopoutWindow({ popout }: { popout: ThreadPopout }) {
  const thread = useThreadShell(popout.threadRef);

  useEffect(() => {
    popout.window.document.title = thread?.title ? `${thread.title} — KM Code` : "KM Code";
  }, [popout.window, thread?.title]);

  return createPortal(
    <OwnerWindowContext.Provider value={popout.window}>
      <PortalContainerContext.Provider value={popout.popups}>
        <TooltipProvider>
          <ComposerHandleContext.Provider value={null}>
            <ConfirmDialogHost />
            <Suspense fallback={null}>
              <ChatView
                key={popout.key}
                environmentId={popout.threadRef.environmentId}
                threadId={popout.threadRef.threadId}
                routeKind="server"
              />
            </Suspense>
          </ComposerHandleContext.Provider>
        </TooltipProvider>
      </PortalContainerContext.Provider>
    </OwnerWindowContext.Provider>,
    popout.chat,
  );
}
