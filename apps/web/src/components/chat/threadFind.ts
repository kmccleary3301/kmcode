import type {
  OrchestrationV2SearchThreadInput,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

export type ThreadFindStart = NonNullable<OrchestrationV2SearchThreadInput["start"]>;
export type ThreadFindPositionReader = (query: string) => ThreadFindStart | undefined;

export function buildThreadFindInput({
  threadId,
  query,
  start,
  offset,
  skills,
  serverSkills,
  providerInstanceId,
}: {
  readonly threadId: ThreadId;
  readonly query: string;
  readonly start: ThreadFindStart | undefined;
  readonly offset: number;
  readonly skills: readonly {
    readonly name: string;
    readonly displayName?: string | undefined;
  }[];
  readonly serverSkills: boolean;
  readonly providerInstanceId?: ProviderInstanceId | null | undefined;
}): OrchestrationV2SearchThreadInput {
  return {
    threadId,
    query,
    ...(start ? { start } : {}),
    ...(offset !== 0 ? { offset } : {}),
    ...(serverSkills
      ? providerInstanceId
        ? { providerInstanceId }
        : {}
      : {
          skills: skills.map(({ name, displayName }) => ({
            name,
            ...(displayName === undefined ? {} : { displayName }),
          })),
        }),
  };
}

/** One occurrence of the query inside a searchable timeline entry. */
export interface ThreadFindMatch {
  readonly entryId: string;
  /** The turn to expand when the matching entry is folded. */
  readonly runId: RunId | null;
  /** Zero-based occurrence within this timeline entry. */
  readonly occurrence: number;
}

function clampThreadFindIndex(index: number, total: number): number {
  if (total <= 0 || !Number.isFinite(index) || index < 0) return 0;
  return Math.min(Math.trunc(index), total - 1);
}

export function stepThreadFindIndex(index: number, total: number, delta: number): number {
  if (total <= 0) return 0;
  const clamped = clampThreadFindIndex(index, total);
  return (((clamped + delta) % total) + total) % total;
}

export function formatThreadFindCount(index: number, total: number): string {
  return total <= 0 ? "0/0" : `${clampThreadFindIndex(index, total) + 1}/${total}`;
}
