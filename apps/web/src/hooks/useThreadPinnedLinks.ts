import {
  AuthOrchestrationOperateScope,
  normalizePinnedThreadLinkTitle,
  normalizePinnedThreadUrl,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import {
  getPinnedThreadLinks,
  mergePinnedThreadLinks,
  pinThreadLink,
  unpinThreadLink,
  usePinnedThreadLinks,
  type ResolvedPinnedThreadLink,
} from "~/pinnedThreadLinks";
import { readThreadProjection, useServerConfigs, useThreadProjection } from "~/state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

export function readResolvedPinnedThreadLinks(
  ref: ScopedThreadRef,
): readonly ResolvedPinnedThreadLink[] {
  const serverLinks = readThreadProjection(ref)?.projection.thread?.pinnedLinks;
  return mergePinnedThreadLinks(serverLinks, getPinnedThreadLinks(ref));
}

export function useThreadPinnedLinks(threadRef: ScopedThreadRef | null | undefined) {
  const ref = threadRef ?? null;
  const projection = useThreadProjection(ref);
  const localUrls = usePinnedThreadLinks(ref);
  const configs = useServerConfigs();
  const canOperate = useEnvironmentScope(ref?.environmentId ?? null, AuthOrchestrationOperateScope);
  const supportsServerPinnedLinks =
    ref !== null &&
    configs.get(ref.environmentId)?.environment.capabilities.threadPinnedLinks === true;
  const canPersistToServer = ref !== null && canOperate && supportsServerPinnedLinks;
  const canEdit = ref !== null && (!supportsServerPinnedLinks || canOperate);
  const pinCommand = useAtomCommand(threadEnvironment.pinLink, { reportFailure: false });
  const unpinCommand = useAtomCommand(threadEnvironment.unpinLink, { reportFailure: false });
  const links = mergePinnedThreadLinks(projection?.projection.thread?.pinnedLinks, localUrls);

  const pinLink = async (rawUrl: string, rawTitle?: string | null) => {
    if (ref === null) throw new Error("Cannot save links for this thread.");
    const url = normalizePinnedThreadUrl(rawUrl);
    if (url === null) {
      throw new Error("Only HTTP and HTTPS URLs without credentials can be pinned.");
    }
    const title = normalizePinnedThreadLinkTitle(rawTitle);
    if (supportsServerPinnedLinks) {
      if (!readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)) {
        throw new Error("You do not have permission to pin links in this environment.");
      }
      const result = await pinCommand({
        environmentId: ref.environmentId,
        input: {
          threadId: ref.threadId,
          url,
          ...(title === null ? {} : { title }),
          source: "user",
        },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) throw new Error("Pin update interrupted.");
        throw squashAtomCommandFailure(result);
      }
      try {
        unpinThreadLink(ref, url);
      } catch {
        // The server pin is committed; local cleanup must not report it as a failure.
      }
      return;
    }
    pinThreadLink(ref, url);
  };

  const unpinLink = async (rawUrl: string) => {
    if (ref === null) throw new Error("Cannot save links for this thread.");
    const url = normalizePinnedThreadUrl(rawUrl);
    if (url === null) return;
    const serverLinks =
      readThreadProjection(ref)?.projection.thread.pinnedLinks ??
      projection?.projection.thread.pinnedLinks ??
      [];
    const onServer = serverLinks.some((entry) => normalizePinnedThreadUrl(entry.url) === url);
    const onLocal = getPinnedThreadLinks(ref).includes(url);
    if (onServer) {
      if (
        !supportsServerPinnedLinks ||
        !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
      ) {
        throw new Error("You do not have permission to unpin links in this environment.");
      }
      const result = await unpinCommand({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, url },
      });
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) throw new Error("Unpin update interrupted.");
        throw squashAtomCommandFailure(result);
      }
    }
    if (onLocal) unpinThreadLink(ref, url);
  };

  return { links, canPersistToServer, canEdit, pinLink, unpinLink };
}
