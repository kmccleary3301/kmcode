import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import {
  createEnvironmentPresentationAtoms,
  createEnvironmentSummaryAtoms,
} from "@t3tools/client-runtime/state/presentation";
import { createEnvironmentServerConfigsAtom } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, HostPressure, ServerConfig } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { shallow } from "zustand/shallow";

import { environmentCatalog } from "../connection/catalog";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";

const presentationConfigAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ServerConfig | null => {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    if (config === null) return null;
    const { hostPressure: _hostPressure, ...presentation } = config;
    const previous = Option.getOrNull(get.self<ServerConfig | null>());
    return previous !== null && shallow(previous, presentation) ? previous : presentation;
  }).pipe(Atom.withLabel(`web-environment-presentation-config:${environmentId}`)),
);

export const environmentPresentations = createEnvironmentPresentationAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: presentationConfigAtom,
});

/** Server configs without host pressure telemetry; pressure widgets read `environmentHostPressureAtom`. */
export const presentationServerConfigsAtom = createEnvironmentServerConfigsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: presentationConfigAtom,
});

// Host telemetry replaces the config on every sample. Only pressure widgets read the samples.
export const environmentHostPressureAtom = Atom.make((get) => {
  const next = new Map<EnvironmentId, HostPressure>();
  for (const [environmentId, config] of get(environmentServerConfigsAtom)) {
    if (config.hostPressure !== undefined) next.set(environmentId, config.hostPressure);
  }
  const previous = Option.getOrNull(get.self<ReadonlyMap<EnvironmentId, HostPressure>>());
  return previous !== null && shallow(previous, next) ? previous : next;
}).pipe(Atom.withLabel("web-environment-host-pressure"));

export const environmentSummaries = createEnvironmentSummaryAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  presentationAtom: environmentPresentations.presentationAtom,
});

const EMPTY_ENVIRONMENT_PRESENTATION_ATOM = Atom.make<EnvironmentPresentation | null>(null).pipe(
  Atom.withLabel("web-environment-presentation:empty"),
);

export function useEnvironmentPresentation(environmentId: EnvironmentId | null) {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const presentation = useAtomValue(
    environmentId === null
      ? EMPTY_ENVIRONMENT_PRESENTATION_ATOM
      : environmentPresentations.presentationAtom(environmentId),
  );
  return {
    isReady: catalog.isReady,
    presentation,
  };
}
