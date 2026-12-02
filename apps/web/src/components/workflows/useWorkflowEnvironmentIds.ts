import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSummaries } from "../../state/presentation";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";

const workflowEnvironmentIdsAtom = Atom.make((get) => {
  const connectedIds = get(environmentSummaries.connectedEnvironmentIdsAtom);
  const configs = get(environmentServerConfigsAtom);
  return connectedIds.filter((id) => configs.get(id)?.settings.workflowsEnabled === true);
});

/** The connected environments whose server has durable workflows enabled. */
export function useWorkflowEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(workflowEnvironmentIdsAtom);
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
