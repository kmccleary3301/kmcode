import { useAtomValue } from "@effect/atom-react";
import { AVAILABLE_CONNECTION_STATE } from "@t3tools/client-runtime/connection";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMemo } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { environmentStarting } from "./workflowsStartup.logic";

const workflowEnvironmentIdsAtom = Atom.make((get) => {
  const connectedIds = get(environmentSummaries.connectedEnvironmentIdsAtom);
  const configs = get(environmentServerConfigsAtom);
  return connectedIds.filter((id) => configs.get(id)?.settings.workflowsEnabled === true);
});

const environmentStartingAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const catalog = get(environmentCatalog.catalogValueAtom);
    const presentation = get(environmentPresentations.presentationAtom(environmentId));
    const state = Option.getOrElse(
      AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
      () => AVAILABLE_CONNECTION_STATE,
    );
    const unreachable =
      catalog.isReady &&
      (!catalog.entries.has(environmentId) ||
        catalog.entries.get(environmentId)?.enabled === false);
    return environmentStarting({
      phase: presentation?.connection.phase ?? null,
      unreachable,
      hasServerConfig: presentation?.serverConfig != null,
      connectedBefore: state.generation > 0,
    });
  }),
);

const workflowsStartingAtom = Atom.family((asked: EnvironmentId | null) =>
  Atom.make((get) => {
    if (asked !== null) return get(environmentStartingAtom(asked));
    if (get(workflowEnvironmentIdsAtom).length > 0) return false;
    const catalog = get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return true;
    return Array.from(enabledEnvironmentIds(catalog)).some((id) =>
      get(environmentStartingAtom(id)),
    );
  }),
);

/** The connected environments whose server has durable workflows enabled. */
export function useWorkflowEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(workflowEnvironmentIdsAtom);
}

/**
 * Whether the app is still starting up for `asked`, or with none asked for any environment that
 * could have workflows: until then the page cannot say one is away or has workflows off.
 */
export function useWorkflowsStarting(asked: EnvironmentId | null): boolean {
  return useAtomValue(workflowsStartingAtom(asked));
}

export function useWorkflowSnapshots() {
  const environmentIds = useWorkflowEnvironmentIds();
  const snapshotsAtom = useMemo(
    () => serverEnvironment.workflowsLiveAcross(environmentIds),
    [environmentIds],
  );
  return useAtomValue(snapshotsAtom);
}

export function useWorkflowNeedsYouCount(): number {
  const environmentIds = useWorkflowEnvironmentIds();
  const countsAtom = useMemo(
    () => serverEnvironment.workflowCountsAcross(environmentIds),
    [environmentIds],
  );
  return useAtomValue(countsAtom).reduce(
    (total, { result }) => total + (result._tag === "Success" ? result.value.needsYou : 0),
    0,
  );
}

export function readWorkflowEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return appAtomRegistry.get(workflowEnvironmentIdsAtom);
}
