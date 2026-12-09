import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, PreviewRuntime, PreviewSessionSnapshot } from "@t3tools/contracts";
import { isLoopbackHost, normalizePreviewUrl } from "@t3tools/shared/preview";

import { isElectron } from "~/env";
import { isPreviewSupportedInRuntime } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import {
  readEnvironmentSupportsServerBrowser,
  useEnvironmentSupportsServerBrowser,
} from "~/state/entities";

const LOOPBACK_IPV4_PATTERN = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

function isLoopbackPreviewUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(normalizePreviewUrl(rawUrl)).hostname.toLowerCase();
    const normalizedHostname = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
    return (
      isLoopbackHost(normalizedHostname) ||
      normalizedHostname.endsWith(".localhost") ||
      LOOPBACK_IPV4_PATTERN.test(normalizedHostname)
    );
  } catch {
    return true;
  }
}

/**
 * Chooses whether a newly opened preview tab should run on the environment's
 * server browser or natively in the Electron desktop app's `<webview>`.
 *
 * - Non-Electron clients always need `"server"` when the environment supports it.
 * - Electron's primary environment uses `"server"` because `rendersServerTabNatively`
 *   still renders those tabs natively in `<webview>` while sharing them with agents.
 * - On remote/secondary environments, Electron opens blank tabs and non-loopback URLs
 *   in a native `<webview>` (`undefined`) instead of streaming screenshots over the wire.
 * - Loopback URLs on remote environments stay on `"server"` so the remote host can
 *   reach its own `localhost` services.
 */
export function selectPreviewRuntime(input: {
  readonly isDesktopApp: boolean;
  readonly environmentId: EnvironmentId;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly supportsServerBrowser: boolean;
  readonly url?: string;
}): PreviewRuntime | undefined {
  if (!input.supportsServerBrowser) return undefined;
  if (!input.isDesktopApp) return "server";
  if (input.primaryEnvironmentId !== null && input.environmentId === input.primaryEnvironmentId) {
    return "server";
  }
  if (input.url === undefined || !isLoopbackPreviewUrl(input.url)) {
    return undefined;
  }
  return "server";
}

export function previewRuntimeFor(
  environmentId: EnvironmentId,
  url?: string,
): PreviewRuntime | undefined {
  return selectPreviewRuntime({
    isDesktopApp: isElectron,
    environmentId,
    primaryEnvironmentId: appAtomRegistry.get(primaryEnvironmentIdAtom),
    supportsServerBrowser: readEnvironmentSupportsServerBrowser(environmentId),
    ...(url === undefined ? {} : { url }),
  });
}

/** Electron hosts its own browser tabs; other clients need the environment to host them. */
export function isPreviewAvailableFor(environmentId: EnvironmentId): boolean {
  return isPreviewSupportedInRuntime() || readEnvironmentSupportsServerBrowser(environmentId);
}

export function usePreviewAvailable(environmentId: EnvironmentId | null): boolean {
  const serverBrowser = useEnvironmentSupportsServerBrowser(environmentId);
  return isPreviewSupportedInRuntime() || serverBrowser;
}

/**
 * Whether this client draws a server tab with its own `<webview>`. The desktop
 * app renders tabs of the server it launched, which drives them over the
 * desktop browser channel; every other client and environment streams them.
 */
export function rendersServerTabNatively(
  environmentId: EnvironmentId,
  primaryEnvironmentId: EnvironmentId | null,
  snapshot: Pick<PreviewSessionSnapshot, "runtime" | "headless"> | null | undefined,
): boolean {
  return (
    isElectron &&
    snapshot?.runtime === "server" &&
    !snapshot.headless &&
    primaryEnvironmentId !== null &&
    environmentId === primaryEnvironmentId
  );
}

export function useRendersServerTabNatively(
  environmentId: EnvironmentId,
  snapshot: Pick<PreviewSessionSnapshot, "runtime" | "headless"> | null | undefined,
): boolean {
  return rendersServerTabNatively(environmentId, useAtomValue(primaryEnvironmentIdAtom), snapshot);
}
