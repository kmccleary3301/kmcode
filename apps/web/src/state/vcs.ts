import {
  createVcsActionManager,
  createVcsEnvironmentAtoms,
} from "@t3tools/client-runtime/state/vcs";
import * as Equal from "effect/Equal";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";

const vcs = createVcsEnvironmentAtoms(connectionAtomRuntime);
const statusWithEquality = Atom.family((status: ReturnType<typeof vcs.status>) =>
  Atom.withEquality(
    status,
    (previous, next) =>
      Object.is(previous, next) ||
      (AsyncResult.isSuccess(previous) &&
        AsyncResult.isSuccess(next) &&
        previous.waiting === next.waiting &&
        Equal.equals(previous.value, next.value)),
  ),
);

export const vcsEnvironment = {
  ...vcs,
  status: (target: Parameters<typeof vcs.status>[0]) => statusWithEquality(vcs.status(target)),
};
export const vcsActionManager = createVcsActionManager(connectionAtomRuntime);
