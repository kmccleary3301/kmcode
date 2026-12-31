import { useAtomMount } from "@effect/atom-react";
import { request, subscribe } from "@t3tools/client-runtime/rpc";
import { followStreamInEnvironment } from "@t3tools/client-runtime/state/runtime";
import { type AperturePageCall, type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { randomUUID } from "../lib/utils";
import { useEnvironments } from "../state/environments";

/** What an agent may see and change of the page around the app. The page owns both shapes. */
export interface EmbedPage {
  readonly read: () => unknown;
  readonly commands: () => unknown;
  readonly run: (command: string, input: unknown) => Promise<unknown>;
}

let page: EmbedPage | undefined;

export function offerPage(offered: EmbedPage | undefined): void {
  page = offered;
}

const pageId = randomUUID();

/** Null when the page failed at it. */
async function answer(call: AperturePageCall): Promise<unknown> {
  if (page === undefined) return null;
  try {
    if (call.type === "read") return { page: page.read(), commands: page.commands() };
    return await page.run(call.command, call.input);
  } catch (error) {
    console.error("The page could not do what an agent asked.", error);
    return null;
  }
}

/** Answers one server's agents for as long as it is connected. One change at a time, in order. */
const answering = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime.atom(
    followStreamInEnvironment(
      environmentId,
      subscribe(WS_METHODS.aperturePageServe, { pageId }).pipe(
        Stream.mapEffect(({ id, call }) =>
          Effect.promise(() => answer(call)).pipe(
            Effect.flatMap((result) =>
              request(WS_METHODS.aperturePageAnswer, { id, result: JSON.stringify(result) }),
            ),
            Effect.ignore,
          ),
        ),
      ),
    ),
  ),
);

function PageForServer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  useAtomMount(answering(environmentId));
  return null;
}

export function EmbeddedPage() {
  const { environments } = useEnvironments();
  if (page === undefined) return null;
  return environments
    .filter(({ serverConfig }) => serverConfig?.environment.capabilities.aperturePages === true)
    .map(({ environmentId }) => (
      <PageForServer key={environmentId} environmentId={environmentId} />
    ));
}
