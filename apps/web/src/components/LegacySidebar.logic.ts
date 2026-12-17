import { msg } from "gt-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuItem } from "@t3tools/contracts";
import type { AsyncResult } from "effect/reactivity";
import { m, type MessageResolver } from "../i18n/messages";
export function resolveLegacySidebarProjectThreadPreview<TThread>(input: {
  readonly threads: readonly TThread[];
  readonly previewCount: number;
  readonly activeThreadKey: string | null;
  readonly collapsed: boolean;
  readonly showAll: boolean;
  readonly getThreadKey: (thread: TThread) => string;
}): {
  readonly threads: readonly TThread[];
  readonly hiddenThreads: readonly TThread[];
  readonly canShowLess: boolean;
} {
  const previewCount = input.collapsed ? 0 : input.previewCount;
  const tail = input.threads.slice(previewCount);
  const hiddenThreads = tail.filter(
    (thread) => input.getThreadKey(thread) !== input.activeThreadKey,
  );
  const showAll = !input.collapsed && input.showAll;
  const listsAll = showAll || hiddenThreads.length === 0;

  return {
    threads: listsAll
      ? input.threads
      : [
          ...input.threads.slice(0, previewCount),
          ...tail.filter((thread) => input.getThreadKey(thread) === input.activeThreadKey),
        ],
    hiddenThreads: listsAll ? [] : hiddenThreads,
    canShowLess: showAll && hiddenThreads.length > 0,
  };
}

export function resolveLegacyProjectDragIndices(
  groups: readonly { readonly projectKey: string }[],
  activeKey: string,
  overKey: string,
): { readonly from: number; readonly to: number } | null {
  if (activeKey === overKey) return null;
  const from = groups.findIndex((group) => group.projectKey === activeKey);
  const to = groups.findIndex((group) => group.projectKey === overKey);
  return from < 0 || to < 0 ? null : { from, to };
}

export async function archiveSelectedThreadEntries<
  TEntry extends { readonly threadKey: string },
>(input: {
  entries: readonly TEntry[];
  archive: (entry: TEntry, onArchived: () => void) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<{
  archivedThreadKeys: readonly string[];
  mutationFailure: AsyncResult.Failure<unknown, unknown> | null;
  followupFailures: readonly AsyncResult.Failure<unknown, unknown>[];
}> {
  const archivedThreadKeys: string[] = [];
  const followupFailures: AsyncResult.Failure<unknown, unknown>[] = [];

  for (const entry of input.entries) {
    let didArchive = false;
    const result = await input.archive(entry, () => {
      didArchive = true;
    });
    if (result._tag === "Failure") {
      if (didArchive) {
        archivedThreadKeys.push(entry.threadKey);
        followupFailures.push(result);
        continue;
      }
      return { archivedThreadKeys, mutationFailure: result, followupFailures };
    }
    archivedThreadKeys.push(entry.threadKey);
  }

  return { archivedThreadKeys, mutationFailure: null, followupFailures };
}

export function buildMultiSelectThreadContextMenuItems(
  input: {
    count: number;
    hasRunningThread: boolean;
  },
  resolve: MessageResolver = m,
): readonly ContextMenuItem<"mark-unread" | "archive" | "delete">[] {
  return [
    {
      id: "mark-unread",
      label: resolve(msg`Mark unread (${{ count: input.count }})`),
    },
    {
      id: "archive",
      label: resolve(msg`Archive (${{ count: input.count }})`),
      disabled: input.hasRunningThread,
    },
    {
      id: "delete",
      label: resolve(msg`Delete (${{ count: input.count }})`),
      destructive: true,
    },
  ];
}

export function isContextMenuPointerDown(input: {
  button: number;
  ctrlKey: boolean;
  isMac: boolean;
}): boolean {
  if (input.button === 2) return true;
  return input.isMac && input.button === 0 && input.ctrlKey;
}

export function shouldClearThreadSelectionOnMouseDown(target: HTMLElement | null): boolean {
  return target === null || !target.closest("[data-thread-item], [data-thread-selection-safe]");
}
