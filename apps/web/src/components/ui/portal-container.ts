import { createContext, use } from "react";

import { embedHost } from "~/embed/host";

/**
 * Where popups mount. Unset means this document's body. A thread pop-out sets its own window's
 * body, because a popup left in the main window opens on the wrong screen. An app inside another
 * page keeps its popups in its own element.
 */
export const PortalContainerContext = createContext<HTMLElement | undefined>(undefined);

export const usePortalContainer = () => use(PortalContainerContext) ?? embedHost()?.popups;
