import { useAtomValue } from "@effect/atom-react";
import {
  allowsPreviewTunnel,
  type EnvironmentId,
  type PreviewRuntime,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts";
import { isLocalLoopbackHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import { isLoopbackHost, normalizePreviewUrl } from "@t3tools/shared/preview";

import { Atom } from "effect/reactivity";

import { environmentCatalog } from "~/connection/catalog";
import { isElectron } from "~/env";
import { isPreviewSupportedInRuntime } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import {
  readEnvironmentSupportsServerBrowser,
  useEnvironmentSupportsServerBrowser,
} from "~/state/entities";
import { environmentServerConfigsAtom } from "~/state/server";

import { tunnelsEnvironmentLoopback } from "./browserTargetResolver";

/** Whether this desktop loads the environment's localhost itself: it is local, or its tunnel is on. */
const desktopLoadsLoopbackAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const target = get(environmentCatalog.catalogValueAtom).entries.get(environmentId)?.target;
    if (!tunnelsEnvironmentLoopback(target)) return true;
    const config = get(environmentServerConfigsAtom).get(environmentId);
    return config !== undefined && allowsPreviewTunnel(config);
  }).pipe(Atom.withLabel(`preview:desktop-loads-loopback:${environmentId}`)),
);

const isLoopbackPreviewUrl = (rawUrl: string): boolean => {
  try {
    const hostname = normalizeHostname(new URL(normalizePreviewUrl(rawUrl)).hostname);
    return (
      isLoopbackHost(hostname) || isLocalLoopbackHost(hostname) || hostname.endsWith(".localhost")
    );
  } catch {
    return true;
  }
};

export function selectPreviewRuntime(input: {
  readonly environmentId: EnvironmentId;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly supportsServerBrowser: boolean;
  readonly supportsNativePreview: boolean;
  readonly desktopLoadsLoopback: boolean;
  readonly url?: string;
}): PreviewRuntime | undefined {
  if (!input.supportsServerBrowser) return undefined;
  if (!input.supportsNativePreview || input.environmentId === input.primaryEnvironmentId) {
    return "server";
  }
  if (input.url === undefined || !isLoopbackPreviewUrl(input.url)) return undefined;
  return input.desktopLoadsLoopback ? undefined : "server";
}

export function previewRuntimeFor(
  environmentId: EnvironmentId,
  url?: string,
): PreviewRuntime | undefined {
  const supportsServerBrowser = readEnvironmentSupportsServerBrowser(environmentId);
  if (!supportsServerBrowser) return undefined;
  const primaryEnvironmentId = appAtomRegistry.get(primaryEnvironmentIdAtom);
  const supportsNativePreview = isPreviewSupportedInRuntime();
  return selectPreviewRuntime({
    environmentId,
    primaryEnvironmentId,
    supportsServerBrowser,
    supportsNativePreview,
    desktopLoadsLoopback:
      supportsNativePreview && environmentId !== primaryEnvironmentId
        ? appAtomRegistry.get(desktopLoadsLoopbackAtom(environmentId))
        : false,
    ...(url === undefined ? {} : { url }),
  });
}

export function alternatePreviewRuntime(
  environmentId: EnvironmentId,
  primaryEnvironmentId: EnvironmentId | null,
  serverBrowser: boolean,
  desktopLoadsLoopback: boolean,
  snapshot: Pick<PreviewSessionSnapshot, "runtime"> | null | undefined,
): PreviewRuntime | null {
  if (!snapshot || !serverBrowser || !isPreviewSupportedInRuntime()) return null;
  if (environmentId === primaryEnvironmentId) return null;
  if (snapshot.runtime === "server") return desktopLoadsLoopback ? "desktop" : null;
  return "server";
}

export function useDesktopLoadsLoopback(environmentId: EnvironmentId): boolean {
  return useAtomValue(desktopLoadsLoopbackAtom(environmentId));
}

export function isPreviewAvailableFor(environmentId: EnvironmentId): boolean {
  return isPreviewSupportedInRuntime() || readEnvironmentSupportsServerBrowser(environmentId);
}

export function usePreviewAvailable(environmentId: EnvironmentId | null): boolean {
  const serverBrowser = useEnvironmentSupportsServerBrowser(environmentId);
  return isPreviewSupportedInRuntime() || serverBrowser;
}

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
