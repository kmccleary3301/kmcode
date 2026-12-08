import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

const EMPTY_ASYNC_RESULT_ATOM = Atom.make(AsyncResult.initial<never, never>(false)).pipe(
  Atom.withLabel("web-environment-query:empty"),
);

export interface EnvironmentQueryView<A, E = unknown> {
  readonly data: A | null;
  readonly dataUpdatedAt: number;
  readonly error: string | null;
  readonly failure: E | null;
  readonly isPending: boolean;
  readonly isSuccess: boolean;
  readonly refresh: () => void;
}

export function formatEnvironmentQueryError(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "The environment request failed.";
}

export function useEnvironmentQuery<A, E>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>> | null,
): EnvironmentQueryView<A, E> {
  const selectedAtom = atom ?? EMPTY_ASYNC_RESULT_ATOM;
  const result = useAtomValue(selectedAtom);
  const refresh = useAtomRefresh(selectedAtom);
  return {
    data: Option.getOrNull(AsyncResult.value(result)),
    dataUpdatedAt:
      result._tag === "Success"
        ? result.timestamp
        : result._tag === "Failure"
          ? (Option.getOrNull(result.previousSuccess)?.timestamp ?? 0)
          : 0,
    error: result._tag === "Failure" ? formatEnvironmentQueryError(result.cause) : null,
    failure:
      result._tag === "Failure" ? Option.getOrNull(Cause.findErrorOption(result.cause)) : null,
    isPending: atom !== null && result.waiting,
    isSuccess: result._tag === "Success",
    refresh,
  };
}

const queryDataAtoms = new WeakMap<object, Atom.Atom<unknown>>();

/**
 * A query's data compared by value, so it holds through a refetch's `waiting` and `timestamp`
 * changes and through a refetch that brings the same data back. For small results: comparing
 * walks the whole value.
 */
export function environmentQueryDataAtom<A, E>(
  query: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
): Atom.Atom<A | null> {
  let atom = queryDataAtoms.get(query) as Atom.Atom<A | null> | undefined;
  if (atom === undefined) {
    atom = Atom.map(query, (result): A | null => Option.getOrNull(AsyncResult.value(result))).pipe(
      Atom.withEquality<A | null>(Equal.equals),
    );
    queryDataAtoms.set(query, atom);
  }
  return atom;
}

/** Reads `environmentQueryDataAtom`: a reader of the data alone renders only when it changes. */
export function useEnvironmentQueryData<A, E>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>> | null,
): A | null {
  return useAtomValue(environmentQueryDataAtom<A, E>(atom ?? EMPTY_ASYNC_RESULT_ATOM));
}
