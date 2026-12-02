import type { EnvironmentId, ForwardedPort, PortForwardHost } from "@t3tools/contracts";

import {
  isPortForwardingAvailable,
  startPortForward,
  stopPortForward,
  useForwardedPorts,
} from "./portForwarding";

/** The desktop's existing port-forwarding bridge is the only forwarding transport. */
export const canForwardPorts = isPortForwardingAvailable;

export function usePortForwards(): ReadonlyArray<ForwardedPort> {
  return useForwardedPorts();
}

export function hasPortForward(
  forwards: ReadonlyArray<ForwardedPort>,
  environmentId: EnvironmentId,
  remotePort: number,
): boolean {
  return forwards.some(
    (forward) => forward.environmentId === environmentId && forward.remotePort === remotePort,
  );
}

export function portForwardHostForDiscoveredServer(host: string): PortForwardHost {
  return host === "127.0.0.1" || host === "::1" ? host : "localhost";
}

export function forwardPort(
  environmentId: EnvironmentId,
  remotePort: number,
  remoteHost: PortForwardHost = "localhost",
): Promise<ForwardedPort> {
  return startPortForward({
    environmentId,
    remotePort,
    remoteHost,
    localPort: remotePort,
    origin: "user",
  });
}

export function stopForwardedPort(forward: ForwardedPort): Promise<void> {
  return stopPortForward(
    {
      environmentId: forward.environmentId,
      remotePort: forward.remotePort,
      remoteHost: forward.remoteHost,
    },
    [{ host: forward.remoteHost, port: forward.remotePort, pid: null }],
  );
}

/** The desktop listener stays on loopback; retain a discovered URL's path and query. */
export function forwardedUrl(forward: ForwardedPort, url?: string): string {
  const local = new URL(url ?? `http://${forward.localAddress}/`);
  local.hostname = "localhost";
  local.port = String(forward.localPort);
  return local.toString();
}
