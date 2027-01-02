import { useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import {
  type AssetUrlState as RuntimeAssetUrlState,
  assetUrlStateFromResult,
  blockedAssetUrlState,
  EMPTY_ASSET_URL_ATOM,
  isAssetUrlRefused,
  makeRevisionedAssetUrlFamily,
  resolveAssetUrl,
  retainShownAssetUrl,
  type ShownAssetUrl,
} from "@t3tools/client-runtime/state/assets";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";

import { assetEnvironment } from "~/state/assets";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { environmentPresentations } from "~/state/presentation";
import { usePreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

export { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";

export type AssetUrlState = RuntimeAssetUrlState & { readonly waiting?: boolean };

const revisionedAssetUrl = makeRevisionedAssetUrlFamily(assetEnvironment.createUrl);

/**
 * Pass `revision` for a workspace file whose bytes can change under the same
 * path; each new revision gets a freshly minted URL.
 */
export function useAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  revision?: string | null,
): AssetUrlState {
  const blocked = blockedAssetUrlState(
    resource,
    useFilesystemReadAccess(environmentId, useMessages()),
  );
  const preparedConnection = usePreparedConnection(environmentId);
  const result = useAtomValue(
    blocked !== null || environmentId === null || resource === null
      ? EMPTY_ASSET_URL_ATOM
      : revision === undefined
        ? assetEnvironment.createUrl({ environmentId, input: { resource } })
        : revisionedAssetUrl({ environmentId, input: { resource }, revision }),
  );
  if (blocked !== null) return blocked;
  return {
    ...assetUrlStateFromResult(
      result,
      preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null,
    ),
    ...(result.waiting ? { waiting: true } : {}),
  };
}

const NO_CONNECTION_PHASE_ATOM = Atom.make<EnvironmentConnectionPhase | undefined>(undefined);

/**
 * `state` for an image shown in place: once resolved, the URL stays through a dropped
 * connection, so the loaded image stays on screen until the host refuses it.
 */
export function useShownImageAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  state: AssetUrlState,
): AssetUrlState {
  const connectionPhase = useAtomValue(
    environmentId === null
      ? NO_CONNECTION_PHASE_ATOM
      : environmentPresentations.connectionPhaseAtom(environmentId),
  );
  const key = JSON.stringify([environmentId, resource]);
  const [shown, setShown] = useState<ShownAssetUrl | null>(null);
  const next = retainShownAssetUrl(
    shown,
    key,
    state,
    isAssetUrlRefused(state, connectionPhase, state.waiting === true),
  );
  if (next !== shown) setShown(next);
  return state._tag === "Success" ? state : (next?.state ?? state);
}

export function useAssetUrlRefresh(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
): () => Promise<string | null> {
  const connection = usePreparedConnection(environmentId);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const refresh = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  return async () => {
    if (environmentId === null || resource === null || httpBaseUrl === null) return null;
    const result = await refresh({ environmentId, input: { resource } });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
  };
}

// A frame may load its URL a little after mounting.
const MIN_FRAME_URL_LIFE_MS = 5 * 60_000;

/**
 * A frame keeps its signed URL for its lifetime, because changing `src` reloads
 * the document. Reuse a URL with enough life left; mint a fresh one near expiry.
 */
export function useFrameAssetSrc(
  environmentId: EnvironmentId,
  resource: AssetResource,
): {
  readonly src: string | null;
  readonly failed: boolean;
  readonly refresh: () => Promise<string | null>;
} {
  const [src, setSrc] = useState<string | null>(null);
  const [mintFailed, setMintFailed] = useState(false);
  const assetUrl = useAssetUrlState(src === null ? environmentId : null, resource);
  const cachedUrl = assetUrl._tag === "Success" ? assetUrl.url : null;
  const cachedExpiresAt = assetUrl._tag === "Success" ? assetUrl.expiresAt : 0;
  const cacheFailed = assetUrl._tag === "Failure";
  const refresh = useAssetUrlRefresh(environmentId, resource);
  const refreshRef = useRef(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps in-flight frame URL refreshes on the latest callback as connection state changes
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  const minting = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mints a long-lived asset URL from the environment service and retains it so the iframe document does not reload
  useEffect(() => {
    if (src !== null || minting.current || cacheFailed || cachedUrl === null) return;
    if (cachedExpiresAt - Date.now() > MIN_FRAME_URL_LIFE_MS) {
      // oxlint-disable-next-line react/set-state-in-effect -- A cached URL with enough life left becomes the frame's src once; changing src later would reload the document.
      setSrc(cachedUrl);
      return;
    }
    minting.current = true;
    void refreshRef.current().then(
      (url) => (url === null ? setMintFailed(true) : setSrc(url)),
      () => setMintFailed(true),
    );
  }, [cacheFailed, cachedExpiresAt, cachedUrl, src]);
  return {
    src,
    failed: src === null && (cacheFailed || mintFailed),
    refresh,
  };
}

export function useAssetUrls(
  environmentId: EnvironmentId,
  resources: ReadonlyArray<AssetResource>,
): ReadonlyArray<string | null> {
  const preparedConnection = usePreparedConnection(environmentId);
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  const allowedResources = canReadFiles
    ? resources
    : resources.filter((resource) => !isFileResource(resource));
  const results = useAtomValue(
    assetEnvironment.createUrls({
      environmentId,
      resources: allowedResources,
    }),
  );
  if (preparedConnection._tag === "None") return resources.map(() => null);
  const urls: Array<string | null> = [];
  let resultIndex = 0;
  for (const resource of resources) {
    if (!canReadFiles && isFileResource(resource)) {
      urls.push(null);
      continue;
    }
    const result = results[resultIndex];
    resultIndex += 1;
    urls.push(
      result && AsyncResult.isSuccess(result)
        ? resolveAssetUrl(preparedConnection.value.httpBaseUrl, result.value.relativeUrl)
        : null,
    );
  }
  return urls;
}

/** Width over height of each image, where the host could read its size. */
export function useAssetImageRatios(
  environmentId: EnvironmentId,
  resources: ReadonlyArray<AssetResource>,
): ReadonlyArray<number | null> {
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  const allowed = canReadFiles
    ? resources
    : resources.filter((resource) => !isFileResource(resource));
  const results = useAtomValue(assetEnvironment.createUrls({ environmentId, resources: allowed }));
  const ratios: Array<number | null> = [];
  let resultIndex = 0;
  for (const resource of resources) {
    if (!canReadFiles && isFileResource(resource)) {
      ratios.push(null);
      continue;
    }
    const result = results[resultIndex];
    resultIndex += 1;
    const size = result && AsyncResult.isSuccess(result) ? result.value.imageDimensions : undefined;
    ratios.push(size && size.width > 0 && size.height > 0 ? size.width / size.height : null);
  }
  return ratios;
}

function isFileResource(resource: AssetResource): boolean {
  return (
    resource._tag === "workspace-file" ||
    resource._tag === "media-file" ||
    resource._tag === "draft-workspace-file" ||
    (resource._tag === "native-app-icon" && resource.app._tag === "app-path")
  );
}
