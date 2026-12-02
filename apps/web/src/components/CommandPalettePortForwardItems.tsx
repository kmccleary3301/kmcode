import {
  AuthTerminalOperateScope,
  type EnvironmentId,
  type PortForwardHost,
  type ThreadId,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
} from "@t3tools/contracts";
import { useMemo } from "react";
import { CableIcon, ClipboardCopyIcon, ExternalLinkIcon, SquareIcon } from "lucide-react";

import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { readLocalApi } from "../localApi";
import { useThreadDiscoveredPorts } from "../portDiscoveryState";
import { useEnvironments } from "../state/environments";
import {
  canForwardPorts,
  forwardPort,
  forwardedUrl,
  hasPortForward,
  portForwardHostForDiscoveredServer,
  stopForwardedPort,
  usePortForwards,
} from "../state/portForwards";
import { useEnvironmentsWithScope } from "../state/session";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { toastManager } from "./ui/toast";

/** Prefix of this submenu's group values; the palette rebuilds them live while it is open. */
export const PORT_FORWARD_GROUP_PREFIX = "port-forwards:";

const parsePort = (query: string): number | null => {
  const trimmed = query.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port >= 1 && port <= 65_535 ? port : null;
};

/** Port forwards use KM's existing desktop SSH/HTTP stream and listener. */
export function useCommandPalettePortForwardItem(input: {
  readonly activeThread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
  } | null;
  readonly query: string;
}): CommandPaletteSubmenuItem | null {
  const forwards = usePortForwards();
  const { environments } = useEnvironments();
  const eligible = useMemo(
    () =>
      canForwardPorts()
        ? environments.filter(
            (environment) =>
              environment.environmentId !== PRIMARY_LOCAL_ENVIRONMENT_ID &&
              environment.connection.phase === "connected" &&
              !environment.relayManaged,
          )
        : [],
    [environments],
  );
  const permitted = useEnvironmentsWithScope(eligible, AuthTerminalOperateScope);
  const sources = eligible.filter((environment) => permitted.has(environment.environmentId));
  const threadEnvironmentId = sources.some(
    (environment) => environment.environmentId === input.activeThread?.environmentId,
  )
    ? (input.activeThread?.environmentId ?? null)
    : null;
  const threadServers = useThreadDiscoveredPorts({
    environmentId: threadEnvironmentId,
    threadId: threadEnvironmentId === null ? null : (input.activeThread?.id ?? null),
  });
  if (forwards.length === 0 && sources.length === 0) return null;

  const labelOf = (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    environmentId;

  const start = async (
    environmentId: EnvironmentId,
    remotePort: number,
    remoteHost: PortForwardHost,
  ) => {
    const forward = await forwardPort(environmentId, remotePort, remoteHost);
    toastManager.add({
      type: "success",
      title: `Forwarded port ${remotePort}`,
      description: `Apps on this machine reach it at ${forward.localAddress}.`,
    });
  };

  const forwardedItem = (forward: (typeof forwards)[number]): CommandPaletteSubmenuItem => {
    const address = `localhost:${forward.localPort}`;
    const environment = labelOf(forward.environmentId);
    return {
      kind: "submenu",
      value: `port-forward:${forward.environmentId}:${forward.remoteHost}:${forward.remotePort}`,
      title: address,
      description: `Port ${forward.remotePort} on ${environment}`,
      searchTerms: [address, String(forward.remotePort), environment, "forwarded port"],
      icon: <CableIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <CableIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: "port-forward-actions",
          label: address,
          items: [
            {
              kind: "action",
              value: "port-forward:open",
              title: "Open in browser",
              searchTerms: ["open", "browser"],
              icon: <ExternalLinkIcon className={ITEM_ICON_CLASS} />,
              run: async () => {
                await readLocalApi()?.shell.openExternal(forwardedUrl(forward));
              },
            },
            {
              kind: "action",
              value: "port-forward:copy",
              title: "Copy address",
              searchTerms: ["copy", "address", "url"],
              icon: <ClipboardCopyIcon className={ITEM_ICON_CLASS} />,
              run: async () => {
                await writeTextToClipboard(forwardedUrl(forward));
              },
            },
            {
              kind: "action",
              value: "port-forward:stop",
              title: "Stop forwarding",
              searchTerms: ["stop", "remove", "close"],
              icon: <SquareIcon className={ITEM_ICON_CLASS} />,
              run: () => stopForwardedPort(forward),
            },
          ],
        },
      ],
    };
  };

  const threadServerPorts = new Set<string>();
  const startItems: CommandPaletteActionItem[] = [];
  for (const server of threadServers) {
    if (threadEnvironmentId === null) break;
    const remoteHost = portForwardHostForDiscoveredServer(server.host);
    if (hasPortForward(forwards, threadEnvironmentId, server.port)) continue;
    threadServerPorts.add(`${threadEnvironmentId}:${server.port}`);
    startItems.push({
      kind: "action",
      value: `port-forward:start:${threadEnvironmentId}:${remoteHost}:${server.port}`,
      title: `Forward localhost:${server.port}`,
      description: [labelOf(threadEnvironmentId), server.processName].filter(Boolean).join(" · "),
      searchTerms: [String(server.port), server.processName ?? "", "forward"],
      icon: <CableIcon className={ITEM_ICON_CLASS} />,
      run: () => start(threadEnvironmentId, server.port, remoteHost),
    });
  }

  const typedPort = parsePort(input.query);
  if (typedPort !== null) {
    for (const environment of sources) {
      if (hasPortForward(forwards, environment.environmentId, typedPort)) continue;
      if (threadServerPorts.has(`${environment.environmentId}:${typedPort}`)) continue;
      startItems.push({
        kind: "action",
        value: `port-forward:start:${environment.environmentId}:localhost:${typedPort}`,
        title: `Forward port ${typedPort} from ${environment.label}`,
        searchTerms: [String(typedPort), "forward"],
        icon: <CableIcon className={ITEM_ICON_CLASS} />,
        run: () => start(environment.environmentId, typedPort, "localhost"),
      });
    }
  }

  const groups: CommandPaletteGroup[] = [];
  if (forwards.length > 0) {
    groups.push({
      value: `${PORT_FORWARD_GROUP_PREFIX}forwarded`,
      label: "Forwarded",
      items: forwards.map(forwardedItem),
    });
  }
  if (startItems.length === 0 && sources.length > 0) {
    startItems.push({
      kind: "action",
      value: "port-forward:hint",
      title: "Type a port number to forward it",
      searchTerms: [],
      icon: <CableIcon className={ITEM_ICON_CLASS} />,
      disabled: true,
      run: async () => {},
    });
  }
  // Keep a stable group so a live submenu can be recognized as forwarding while open.
  groups.push({
    value: `${PORT_FORWARD_GROUP_PREFIX}start`,
    label: startItems.length > 0 ? "Forward a port" : "",
    items: startItems,
  });

  return {
    kind: "submenu",
    value: "action:port-forwards",
    title: "Forwarded ports",
    searchTerms: ["forward port", "port forwarding", "forwarded ports", "ports", "tunnel"],
    icon: <CableIcon className={ITEM_ICON_CLASS} />,
    addonIcon: <CableIcon className={ADDON_ICON_CLASS} />,
    groups,
  };
}
