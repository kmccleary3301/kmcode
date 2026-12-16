import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopPortForward,
  type DiscoveredLocalServer,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { Check, Copy, ExternalLink, Plus, Radio, Square, Trash2 } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";
import type { FormEvent } from "react";

import { openDiscoveredPort } from "~/components/preview/openDiscoveredPort";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { Button } from "~/components/ui/button";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { useClientSettings } from "~/hooks/useSettings";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useDiscoveredPortsState } from "~/portDiscoveryState";
import {
  autoForwardErrorsAtom,
  autoForwardedPortsAtom,
  autoForwardingEnabledAtom,
  isPortForwardingAvailable,
  setAutoForwardingEnabled,
  setPortForwardExclusionHidden,
  suppressAutoForwardingPort,
} from "~/state/portForwarding";
import {
  canForwardPorts,
  findPortForward,
  forwardPort,
  forwardedUrl,
  stopAllPortForwards,
  stopPortForward,
  useForwardLocality,
  usePortForwards,
} from "~/state/portForwards";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

interface PortRow {
  readonly port: number;
  readonly server: DiscoveredLocalServer | null;
  readonly forward: DesktopPortForward | null;
  readonly autoError: string | null;
  readonly removed: boolean;
}

function parsePortNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return Number.isSafeInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.length > 0 ? cause.message : fallback;
}

export interface PortsViewProps {
  readonly threadRef: ScopedThreadRef;
}

export function PortsView({ threadRef }: PortsViewProps) {
  const environmentId = threadRef.environmentId;
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const desktop = isPortForwardingAvailable();
  const connected = environment?.connection.phase === "connected";
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const tunnelAvailable = environment !== null && canForwardPorts(environment);
  const locality = useForwardLocality(tunnelAvailable ? environmentId : null);
  const isLocal = environmentId === PRIMARY_LOCAL_ENVIRONMENT_ID || locality === "local";
  const canForward =
    desktop && connected && canOperateTerminal && tunnelAvailable && locality === "remote";
  const previewAvailable = usePreviewAvailable(environmentId);
  const canPreview = connected && canOperatePreview && previewAvailable;
  const previewDisabledReason = !connected
    ? gt`Environment is disconnected.`
    : !canOperatePreview
      ? gt`Preview operate permission is required.`
      : !previewAvailable
        ? gt`Browser preview is unavailable for this environment.`
        : null;
  const forwardDisabledReason = !connected
    ? gt`Environment is disconnected.`
    : !canOperateTerminal
      ? gt`Terminal operate permission is required to forward ports.`
      : !desktop
        ? gt`Port forwarding requires the desktop app.`
        : isLocal
          ? gt`This environment already runs on this computer.`
          : locality === "pending" || locality === "unknown"
            ? gt`Checking whether this environment can be forwarded.`
            : gt`Port forwarding is unavailable for this environment.`;
  const forwards = usePortForwards();
  const autoForwardedPorts = useAtomValue(autoForwardedPortsAtom(environmentId));
  const autoForwardErrors = useAtomValue(autoForwardErrorsAtom(environmentId));
  const autoForwardingEnabled = useAtomValue(autoForwardingEnabledAtom(environmentId));
  const portForwardExclusions = useClientSettings((settings) => settings.portForwardExclusions);
  const autoForwardLimit = useClientSettings((settings) => settings.portAutoForwardLimit);
  const discovery = useDiscoveredPortsState(environmentId);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const stopLocalServerCommand = useAtomCommand(previewEnvironment.stopLocalServer, {
    reportFailure: false,
  });
  const supportsLocalServerStop =
    environment?.serverConfig?.environment.capabilities.localServerStop === true;
  const canStopLocalServer = connected && canOperateTerminal && supportsLocalServerStop;
  const [adding, setAdding] = useState(false);
  const [remotePort, setRemotePort] = useState("");
  const [busyPort, setBusyPort] = useState<number | null>(null);
  const [stoppingServerPort, setStoppingServerPort] = useState<number | null>(null);
  const [previewingPort, setPreviewingPort] = useState<number | null>(null);
  const [copiedPort, setCopiedPort] = useState<number | null>(null);
  const [confirmStopAll, setConfirmStopAll] = useState(false);
  const [stoppingAll, setStoppingAll] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remotePortId = useId();

  const removedEntries = portForwardExclusions.filter(
    (entry) => entry.environmentId === environmentId && entry.hidden,
  );
  const removedPorts = new Set(removedEntries.map((entry) => entry.remotePort));
  const discoveredByPort = new Map<number, DiscoveredLocalServer>();
  for (const server of discovery.servers) {
    if (!isLoopbackHost(server.host) || discoveredByPort.has(server.port)) continue;
    discoveredByPort.set(server.port, server);
  }
  const forwardsByPort = new Map<number, DesktopPortForward>();
  for (const forward of forwards) {
    if (forward.environmentId === environmentId) forwardsByPort.set(forward.remotePort, forward);
  }
  const ports = new Set([...discoveredByPort.keys(), ...forwardsByPort.keys()]);
  const rows: PortRow[] = [...ports]
    .map((port) => ({
      port,
      server: discoveredByPort.get(port) ?? null,
      forward: forwardsByPort.get(port) ?? null,
      autoError: autoForwardErrors[port] ?? null,
      removed: removedPorts.has(port),
    }))
    .filter((row) => !row.removed || row.server !== null || row.forward !== null)
    .sort((left, right) => left.port - right.port);
  const autoForwardCount = rows.filter(
    (row) => row.forward !== null && autoForwardedPorts.has(row.port),
  ).length;

  function canStopDiscoveredServer(
    server: DiscoveredLocalServer | null,
  ): server is DiscoveredLocalServer & { readonly pid: number } {
    return (
      server !== null &&
      server.pid !== null &&
      canStopLocalServer &&
      (server.agent?.threadId === threadRef.threadId ||
        server.terminal?.threadId === threadRef.threadId)
    );
  }

  async function startForward(port: number) {
    if (!canForward) {
      setError(forwardDisabledReason);
      return;
    }
    if (findPortForward(forwards, environmentId, port)) {
      setError(gt`Port ${{ port }} is already forwarded.`);
      return;
    }
    setError(null);
    setBusyPort(port);
    const result = await forwardPort(environmentId, port).then(
      (forward) => ({ ok: true as const, forward }),
      (cause: unknown) => ({ ok: false as const, cause }),
    );
    setBusyPort(null);
    if (!result.ok) {
      setError(errorMessage(result.cause, gt`Could not forward port ${{ port }}.`));
      return;
    }
    setAdding(false);
    setRemotePort("");
  }

  async function stopForward(port: number) {
    setError(null);
    setBusyPort(port);
    const result = await suppressAutoForwardingPort(environmentId, port).then(
      () =>
        stopPortForward(environmentId, port).then(
          () => ({ ok: true as const }),
          (cause: unknown) => ({ ok: false as const, cause }),
        ),
      (cause: unknown) => ({ ok: false as const, cause }),
    );
    setBusyPort(null);
    if (!result.ok)
      setError(errorMessage(result.cause, gt`Could not stop forwarding port ${{ port }}.`));
  }

  async function hidePort(row: PortRow) {
    setError(null);
    setBusyPort(row.port);
    const suppression = await suppressAutoForwardingPort(environmentId, row.port).then(
      () => ({ ok: true as const }),
      (cause: unknown) => ({ ok: false as const, cause }),
    );
    if (!suppression.ok) {
      setBusyPort(null);
      setError(errorMessage(suppression.cause, gt`Could not remove port ${{ port: row.port }}.`));
      return;
    }
    const stop = row.forward
      ? await stopPortForward(environmentId, row.port).then(
          () => ({ ok: true as const }),
          (cause: unknown) => ({ ok: false as const, cause }),
        )
      : { ok: true as const };
    if (!stop.ok) {
      setBusyPort(null);
      setError(errorMessage(stop.cause, gt`Could not stop forwarding port ${{ port: row.port }}.`));
      return;
    }
    const hideCause = await setPortForwardExclusionHidden(environmentId, row.port, true).then(
      () => null,
      (cause: unknown) => cause,
    );
    setBusyPort(null);
    if (hideCause !== null)
      setError(errorMessage(hideCause, gt`Could not remove port ${{ port: row.port }}.`));
  }

  async function restorePort(port: number) {
    setError(null);
    const cause = await setPortForwardExclusionHidden(environmentId, port, false).then(
      () => null,
      (failure: unknown) => failure,
    );
    if (cause !== null) setError(errorMessage(cause, gt`Could not restore port ${{ port }}.`));
  }

  async function stopServer(server: DiscoveredLocalServer | null) {
    if (!canStopDiscoveredServer(server)) return;
    setError(null);
    setStoppingServerPort(server.port);
    const result = await stopLocalServerCommand({
      environmentId,
      input: { pid: server.pid, port: server.port },
    }).then(
      (value) => ({ ok: true as const, value }),
      (cause: unknown) => ({ ok: false as const, cause }),
    );
    setStoppingServerPort(null);
    if (!result.ok) {
      setError(errorMessage(result.cause, gt`Could not stop the server.`));
      return;
    }
    if (result.value._tag === "Failure" && !isAtomCommandInterrupted(result.value)) {
      const failure = squashAtomCommandFailure(result.value);
      setError(errorMessage(failure, gt`Could not stop the server.`));
    }
  }

  async function openPreviewForPort(row: PortRow) {
    const server = row.server;
    if (!canPreview || server === null) return;
    setError(null);
    setPreviewingPort(row.port);
    const result = await openDiscoveredPort({ threadRef, port: server, openPreview });
    setPreviewingPort(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(errorMessage(failure, gt`The preview could not be opened.`));
    }
  }

  async function openInSystemBrowser(row: PortRow) {
    const forward = row.forward;
    const server = row.server;
    const url = forward
      ? forwardedUrl(forward, server?.url)
      : (server?.url ?? `http://localhost:${row.port}/`);
    const api = readLocalApi();
    if (!api) {
      setError(gt`The system browser is unavailable.`);
      return;
    }
    const cause = await api.shell.openExternal(url).then(
      () => null,
      (failure: unknown) => failure,
    );
    if (cause !== null) setError(errorMessage(cause, gt`Could not open the port in your browser.`));
  }

  async function copyForwardedAddress(row: PortRow) {
    if (!row.forward) return;
    const address = `http://localhost:${row.forward.localPort}`;
    const cause = await writeTextToClipboard(address).then(
      () => null,
      (failure: unknown) => failure,
    );
    if (cause !== null) {
      setError(errorMessage(cause, gt`Could not copy the local address.`));
      return;
    }
    setCopiedPort(row.port);
  }

  async function stopAll() {
    setError(null);
    setStoppingAll(true);
    const cause = await stopAllPortForwards().then(
      () => null,
      (failure: unknown) => failure,
    );
    setStoppingAll(false);
    if (cause !== null) setError(errorMessage(cause, gt`Could not stop all port forwards.`));
    setConfirmStopAll(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const port = parsePortNumber(remotePort);
    if (port === null) {
      setError(gt`Port must be a whole number from 1 to 65535.`);
      return;
    }
    void startForward(port);
  }

  return (
    <section
      aria-label={gt`Ports`}
      data-t3-surface="ports-view"
      className="flex h-full min-h-0 flex-col bg-background text-xs"
    >
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <span className="font-medium">
          <T>Ports</T> <span className="text-muted-foreground">{rows.length}</span>
        </span>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!isLocal && desktop ? (
            <label className="flex cursor-pointer select-none items-center gap-1.5 text-muted-foreground">
              <span>
                <T>Auto forward</T>
              </span>
              <Switch
                size="sm"
                checked={autoForwardingEnabled}
                disabled={!connected}
                onCheckedChange={(checked) =>
                  setAutoForwardingEnabled(environmentId, Boolean(checked))
                }
                aria-label={gt`Automatic port forwarding`}
              />
            </label>
          ) : null}
          {removedEntries.length > 0 ? (
            <Button
              size="xs"
              variant="ghost"
              aria-label={
                showRemoved
                  ? gt`Hide removed ports (${{ count: removedEntries.length }})`
                  : gt`Show removed ports (${{ count: removedEntries.length }})`
              }
              onClick={() => setShowRemoved((visible) => !visible)}
            >
              <Radio /> {showRemoved ? <T>Hide</T> : <T>Show</T>}{" "}
              <T>
                removed (<Var>{removedEntries.length}</Var>)
              </T>
            </Button>
          ) : null}
          {desktop && forwards.length > 0 ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busyPort !== null || stoppingAll}
              title={gt`Stop every port forward in every environment`}
              onClick={() => setConfirmStopAll(true)}
            >
              <Square /> <T>Stop all</T>
            </Button>
          ) : null}
          {desktop ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canForward || busyPort !== null}
              title={canForward ? gt`Forward a remote port manually` : forwardDisabledReason}
              onClick={() => {
                setError(null);
                setAdding((visible) => !visible);
              }}
            >
              <Plus /> <T>Add port</T>
            </Button>
          ) : null}
        </div>
      </div>
      {!desktop ? (
        <p className="border-b px-3 py-2 text-muted-foreground">
          <T>
            Remote ports can be opened in Preview. Forwarding a port to this computer requires the
            desktop app.
          </T>
        </p>
      ) : null}
      {!connected ? (
        <p className="border-b px-3 py-2 text-muted-foreground">
          <T>
            Environment disconnected. Existing forwards cannot reach its ports until it reconnects.
          </T>
        </p>
      ) : null}
      {desktop && !isLocal && autoForwardingEnabled && autoForwardCount >= autoForwardLimit ? (
        <p className="border-b px-3 py-2 text-muted-foreground">
          <T>
            Auto-forward limit reached (<Var>{autoForwardLimit}</Var>). New ports wait until a
            forward is freed.
          </T>
        </p>
      ) : null}
      {desktop && connected && !canOperateTerminal ? (
        <p className="border-b px-3 py-2 text-muted-foreground">
          <T>Terminal operate permission is required to forward ports.</T>
        </p>
      ) : null}
      {isLocal ? (
        <p className="border-b px-3 py-2 text-muted-foreground">
          <T>These ports already run on this computer. No forwarding is needed.</T>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="border-b px-3 py-2 text-destructive">
          {error}
        </p>
      ) : null}
      {discovery.isPending ? (
        <p role="status" className="border-b px-3 py-2 text-muted-foreground">
          <T>Looking for listening ports…</T>
        </p>
      ) : null}
      {discovery.error !== null ? (
        <p role="alert" className="border-b px-3 py-2 text-destructive">
          <T>
            Port discovery failed: <Var>{discovery.error}</Var>
          </T>
        </p>
      ) : null}
      {showRemoved && removedEntries.length > 0 ? (
        <section aria-label={gt`Removed ports`} className="border-b px-3 py-2">
          <ul className="flex flex-wrap items-center gap-2">
            {removedEntries.map((entry) => (
              <li
                key={`${entry.environmentId}:${entry.remotePort}`}
                className="flex items-center gap-2"
              >
                <T>
                  Port <Var>{entry.remotePort}</Var> is excluded from auto-forwarding.
                </T>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busyPort !== null}
                  aria-label={gt`Restore removed port ${{ port: entry.remotePort }}`}
                  onClick={() => void restorePort(entry.remotePort)}
                >
                  <T>Restore</T>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {adding ? (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3 border-b p-3">
          <div className="w-32">
            <label htmlFor={remotePortId} className="mb-1 block">
              <T>Remote port</T>
            </label>
            <Input
              id={remotePortId}
              inputMode="numeric"
              value={remotePort}
              onChange={(event) => setRemotePort(event.target.value)}
              placeholder="3000"
              autoFocus
              required
            />
          </div>
          <Button type="submit" size="sm" disabled={!canForward || busyPort !== null}>
            {busyPort !== null ? <T>Forwarding…</T> : <T>Forward</T>}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>
            <T>Cancel</T>
          </Button>
        </form>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {rows.length === 0 ? (
          <p className="p-4 text-muted-foreground">
            {discovery.isPending ? (
              <T>Looking for listening ports…</T>
            ) : discovery.error !== null ? (
              <T>Port discovery is unavailable.</T>
            ) : desktop ? (
              <T>No ports detected. Add a port to forward a remote service.</T>
            ) : (
              <T>No ports detected.</T>
            )}
          </p>
        ) : (
          <table className="w-full whitespace-nowrap text-left">
            <thead className="sticky top-0 z-20 border-b bg-background text-muted-foreground">
              <tr>
                <th className="sticky left-0 z-20 bg-background px-3 py-2 font-medium">
                  <T>Port</T>
                </th>
                {desktop ? (
                  <th className="px-3 py-2 font-medium">
                    <T>Local address</T>
                  </th>
                ) : null}
                <th className="px-3 py-2 font-medium">
                  <T>Running process</T>
                </th>
                {desktop ? (
                  <th className="px-3 py-2 font-medium">
                    <T>Forwarding</T>
                  </th>
                ) : null}
                <th className={cn("px-3 py-2 font-medium", !desktop && "hidden sm:table-cell")}>
                  <T>Status</T>
                </th>
                <th className="px-3 py-2 font-medium">
                  <T>Actions</T>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => {
                const owner =
                  row.server?.agent?.threadId === threadRef.threadId
                    ? gt`Agent-owned`
                    : row.server?.terminal?.threadId === threadRef.threadId
                      ? gt`Terminal-owned`
                      : null;
                return (
                  <tr key={`${environmentId}:${row.port}`}>
                    <td className="sticky left-0 z-10 bg-background px-3 py-2 font-mono">
                      {row.port}
                      <span className="ml-1 block text-3xs text-muted-foreground sm:inline sm:text-xs">
                        {row.server?.host ?? "localhost"}
                      </span>
                    </td>
                    {desktop ? (
                      <td className="px-3 py-2 font-mono">
                        {row.forward ? (
                          `localhost:${row.forward.localPort}`
                        ) : isLocal ? (
                          `localhost:${row.port}`
                        ) : (
                          <T>Not available</T>
                        )}
                      </td>
                    ) : null}
                    <td className="px-3 py-2">
                      <div className="flex flex-col">
                        <span>{row.server?.processName ?? gt`Unknown`}</span>
                        {row.server?.pid !== null && row.server?.pid !== undefined ? (
                          <span className="text-muted-foreground">
                            <T>
                              PID <Var>{row.server.pid}</Var>
                            </T>
                          </span>
                        ) : null}
                        {owner ? (
                          <span className="text-3xs text-muted-foreground">{owner}</span>
                        ) : null}
                      </div>
                    </td>
                    {desktop ? (
                      <td className="px-3 py-2 text-muted-foreground">
                        {row.forward ? (
                          autoForwardedPorts.has(row.port) ? (
                            <T>Auto forwarded</T>
                          ) : (
                            <T>Forwarded manually</T>
                          )
                        ) : row.autoError ? (
                          <T>Auto-forward failed</T>
                        ) : row.removed ? (
                          <T>Excluded</T>
                        ) : (
                          <T>Not forwarded</T>
                        )}
                      </td>
                    ) : null}
                    <td className={cn("px-3 py-2", !desktop && "hidden sm:table-cell")}>
                      {row.autoError ? (
                        <span className="text-destructive">{row.autoError}</span>
                      ) : row.forward ? (
                        <T>Listening</T>
                      ) : !connected ? (
                        <span className="text-muted-foreground">
                          <T>Disconnected</T>
                        </span>
                      ) : row.removed ? (
                        <span className="text-muted-foreground">
                          <T>Excluded from auto-forward</T>
                        </span>
                      ) : isLocal ? (
                        <T>Available locally</T>
                      ) : !canOperatePreview ? (
                        <span className="text-muted-foreground">
                          <T>Permission required</T>
                        </span>
                      ) : !previewAvailable ? (
                        <span className="text-muted-foreground">
                          <T>Preview unavailable</T>
                        </span>
                      ) : (
                        <T>Available in Preview</T>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-1">
                        {canStopDiscoveredServer(row.server) ? (
                          <Button
                            size="icon-xs"
                            variant="ghost-destructive"
                            disabled={stoppingServerPort !== null}
                            aria-label={gt`Stop server on port ${{ port: row.port }}`}
                            title={gt`Stop server`}
                            onClick={() => void stopServer(row.server)}
                          >
                            <Square />
                          </Button>
                        ) : null}
                        {row.forward ? (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Copy address for port ${{ port: row.port }}`}
                            title={gt`Copy local address`}
                            onClick={() => void copyForwardedAddress(row)}
                          >
                            {copiedPort === row.port ? <Check /> : <Copy />}
                          </Button>
                        ) : null}
                        {desktop && (row.forward || isLocal) ? (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Open port ${{ port: row.port }} in browser`}
                            title={gt`Open in system browser`}
                            onClick={() => void openInSystemBrowser(row)}
                          >
                            <ExternalLink />
                          </Button>
                        ) : null}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={
                            !canPreview || row.server === null || previewingPort === row.port
                          }
                          title={
                            row.server === null
                              ? gt`Preview is available for discovered ports.`
                              : (previewDisabledReason ??
                                gt`Open port ${{ port: row.port }} in Preview`)
                          }
                          aria-label={gt`Open port ${{ port: row.port }} in Preview`}
                          onClick={() => void openPreviewForPort(row)}
                        >
                          {previewingPort === row.port ? <T>Opening…</T> : <T>Preview</T>}
                        </Button>
                        {desktop && !isLocal && row.forward ? (
                          <Button
                            size="icon-xs"
                            variant="ghost-destructive"
                            disabled={busyPort !== null}
                            aria-label={gt`Stop forwarding port ${{ port: row.port }}`}
                            title={gt`Stop forwarding`}
                            onClick={() => void stopForward(row.port)}
                          >
                            <Square />
                          </Button>
                        ) : desktop && !isLocal ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!canForward || busyPort !== null}
                            title={canForward ? gt`Forward port` : forwardDisabledReason}
                            onClick={() => void startForward(row.port)}
                          >
                            {busyPort === row.port ? <T>Forwarding…</T> : <T>Forward</T>}
                          </Button>
                        ) : null}
                        {desktop && !isLocal ? (
                          <Button
                            size="icon-xs"
                            variant="ghost-destructive"
                            disabled={busyPort !== null}
                            aria-label={gt`Remove port ${{ port: row.port }}`}
                            title={gt`Exclude from auto-forwarding`}
                            onClick={() => void hidePort(row)}
                          >
                            <Trash2 />
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <AlertDialog
        open={confirmStopAll}
        onOpenChange={(open) => {
          if (busyPort === null && !stoppingAll) setConfirmStopAll(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Stop all port forwards?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>Closes every port that this app is forwarding, in every environment.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose disabled={stoppingAll} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busyPort !== null || stoppingAll}
              onClick={() => void stopAll()}
            >
              <T>Stop all</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
