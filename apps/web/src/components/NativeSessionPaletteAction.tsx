"use client";

import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProviderNativeSessionSummary } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import { HistoryIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../providerInstances";
import { waitForThreadShell } from "../state/entities";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { primaryServerProvidersAtom, serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteView,
} from "./CommandPalette.logic";
import { stackedThreadToast, toastManager } from "./ui/toast";

interface NativeSessionTarget {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly entry: ProviderInstanceEntry;
}

interface LoadedNativeSession {
  readonly target: NativeSessionTarget;
  readonly session: ProviderNativeSessionSummary;
}

interface NativeSessionRequest {
  readonly targetSetKey: string;
  readonly requestVersion: number;
}

export interface NativeSessionTargetLoadResult {
  readonly target: NativeSessionTarget;
  readonly sessions?: ReadonlyArray<ProviderNativeSessionSummary>;
  readonly error?: string;
}

export interface NativeSessionLoadOutcome {
  readonly status: "success" | "partial" | "failure";
  readonly sessions: ReadonlyArray<LoadedNativeSession>;
  readonly errors: ReadonlyArray<string>;
}

export function resolveNativeSessionLoadOutcome(
  results: ReadonlyArray<NativeSessionTargetLoadResult>,
): NativeSessionLoadOutcome {
  const sessions: LoadedNativeSession[] = [];
  const errors: string[] = [];
  let successfulTargets = 0;

  for (const result of results) {
    if (result.sessions === undefined) {
      if (result.error !== undefined) errors.push(result.error);
      continue;
    }
    successfulTargets += 1;
    for (const session of result.sessions) sessions.push({ target: result.target, session });
  }

  sessions.sort((left, right) => right.session.updatedAt.localeCompare(left.session.updatedAt));
  return {
    status:
      successfulTargets === 0
        ? "failure"
        : successfulTargets === results.length
          ? "success"
          : "partial",
    sessions,
    errors,
  };
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export function useNativeSessionPaletteAction(input: {
  readonly pushView: (view: CommandPaletteView) => void;
  readonly closePalette: () => void;
}): CommandPaletteActionItem | null {
  const gt = useGT();
  const navigate = useNavigate();
  const loadNativeSessions = useAtomQueryRunner(serverEnvironment.nativeSessions, {
    reportFailure: false,
  });
  const openNativeSession = useAtomCommand(serverEnvironment.openNativeSession, {
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryProviders = useAtomValue(primaryServerProvidersAtom);
  const providersByEnvironment = useEnvironmentProviders();
  const targets: NativeSessionTarget[] = [];
  for (const environment of environments) {
    if (environment.connection.phase !== "connected") continue;
    const providers =
      providersByEnvironment.get(environment.environmentId) ??
      (environment.environmentId === primaryEnvironmentId ? primaryProviders : []);
    for (const entry of deriveProviderInstanceEntries(providers)) {
      if (
        (entry.driverKind !== "pi" && entry.driverKind !== "omp") ||
        !entry.enabled ||
        !entry.installed
      ) {
        continue;
      }
      targets.push({
        environmentId: environment.environmentId,
        environmentLabel: environment.label,
        entry,
      });
    }
  }
  const targetSetKey =
    JSON.stringify(
      targets.map(({ environmentId, environmentLabel, entry }) => [
        environmentId,
        environmentLabel,
        entry.instanceId,
        entry.displayName,
      ]),
    ) ?? "";
  const [loadingRequest, setLoadingRequest] = useState<NativeSessionRequest | null>(null);
  const [loadingTargetSetKey, setLoadingTargetSetKey] = useState(targetSetKey);
  if (loadingTargetSetKey !== targetSetKey) {
    setLoadingTargetSetKey(targetSetKey);
    setLoadingRequest(null);
  }
  const loadingRef = useRef<NativeSessionRequest | null>(null);
  const targetSetKeyRef = useRef(targetSetKey);
  const requestVersionRef = useRef(0);
  const loading = loadingRequest?.targetSetKey === targetSetKey;

  // Keep in-flight session requests scoped to their target set and this action's lifetime.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidates async session loads when their targets change or this action unmounts
  useEffect(() => {
    targetSetKeyRef.current = targetSetKey;
    requestVersionRef.current += 1;
    loadingRef.current = null;
    return () => {
      requestVersionRef.current += 1;
      loadingRef.current = null;
    };
  }, [targetSetKey]);

  const openPicker = async () => {
    const currentRequest = loadingRef.current;
    if (
      currentRequest?.targetSetKey === targetSetKey &&
      currentRequest.requestVersion === requestVersionRef.current
    ) {
      return;
    }
    const request: NativeSessionRequest = {
      targetSetKey,
      requestVersion: ++requestVersionRef.current,
    };
    loadingRef.current = request;
    setLoadingRequest(request);
    const { requestVersion } = request;

    const clearLoading = () => {
      if (requestVersion === requestVersionRef.current) {
        loadingRef.current = null;
        setLoadingRequest(null);
      }
    };
    // React Compiler cannot lower try/finally, so the cleanup rides the promise.
    await (async () => {
      const results = await Promise.all(
        targets.map(async (target): Promise<NativeSessionTargetLoadResult> => {
          const result = await loadNativeSessions({
            environmentId: target.environmentId,
            input: { providerInstanceId: target.entry.instanceId },
          });
          if (result._tag === "Success") return { target, sessions: result.value.sessions };
          return {
            target,
            ...(!isAtomCommandInterrupted(result)
              ? {
                  error: errorMessage(
                    squashAtomCommandFailure(result),
                    gt`Unknown error loading sessions`,
                  ),
                }
              : {}),
          };
        }),
      );
      if (
        requestVersion !== requestVersionRef.current ||
        targetSetKeyRef.current !== targetSetKey
      ) {
        return;
      }

      const outcome = resolveNativeSessionLoadOutcome(results);
      const describeFailures = (errors: ReadonlyArray<string>): string | undefined => {
        if (errors.length === 0) return undefined;
        return errors.length === 1 ? errors[0] : gt`${errors[0]} (+${errors.length - 1} more)`;
      };
      if (outcome.status !== "success" && outcome.errors.length > 0) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title:
              outcome.status === "failure"
                ? gt`Could not load native sessions`
                : gt`Some native sessions could not be loaded`,
            description: describeFailures(outcome.errors),
          }),
        );
      }

      const items: CommandPaletteActionItem[] =
        outcome.sessions.length === 0
          ? [
              {
                kind: "action",
                value: `native-session:${outcome.status}`,
                searchTerms: [],
                title:
                  outcome.status === "failure"
                    ? gt`Could not load Pi or OMP sessions`
                    : gt`No Pi or OMP sessions found`,
                icon: <HistoryIcon className={ITEM_ICON_CLASS} />,
                disabled: true,
                run: async () => {},
              },
            ]
          : outcome.sessions.map(({ target, session }) => {
              const workspaceTitle = inferProjectTitleFromPath(session.cwd);
              return {
                kind: "action",
                value: `native-session:${target.environmentId}:${target.entry.instanceId}:${session.sessionId}`,
                searchTerms: [
                  session.title,
                  session.cwd,
                  workspaceTitle,
                  target.environmentLabel,
                  session.model ?? "",
                  session.status,
                  target.entry.displayName,
                ],
                title: session.title,
                description: [
                  workspaceTitle,
                  target.environmentLabel,
                  target.entry.displayName,
                  session.model,
                  formatRelativeTimeLabel(session.updatedAt),
                ]
                  .filter((part): part is string => part !== undefined)
                  .join(" · "),
                icon: <HistoryIcon className={ITEM_ICON_CLASS} />,
                keepOpen: true,
                run: async () => {
                  const result = await openNativeSession({
                    environmentId: target.environmentId,
                    input: {
                      providerInstanceId: target.entry.instanceId,
                      sessionId: session.sessionId,
                    },
                  });
                  if (result._tag === "Failure") {
                    if (!isAtomCommandInterrupted(result)) {
                      toastManager.add(
                        stackedThreadToast({
                          type: "error",
                          title: gt`Could not open native session`,
                          description: errorMessage(
                            squashAtomCommandFailure(result),
                            gt`Unknown error opening session`,
                          ),
                        }),
                      );
                    }
                    return;
                  }
                  const threadRef = scopeThreadRef(target.environmentId, result.value.threadId);
                  if (!(await waitForThreadShell(threadRef, 15_000))) {
                    toastManager.add(
                      stackedThreadToast({
                        type: "error",
                        title: gt`Could not open native session`,
                        description: gt`The session was imported, but its thread did not reach this client. Open it from the sidebar.`,
                      }),
                    );
                    return;
                  }
                  input.closePalette();
                  await navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(threadRef),
                  });
                },
              };
            });

      input.pushView({
        addonIcon: <HistoryIcon className={ADDON_ICON_CLASS} />,
        groups: [
          {
            value: "native-sessions",
            label: gt`Native sessions`,
            items,
          },
        ],
      });
    })().finally(clearLoading);
  };

  if (targets.length === 0) return null;
  return {
    kind: "action",
    value: "action:open-native-session",
    searchTerms: ["open", "resume", "pi", "omp", "oh my pi", "native", "session", "history"],
    title: loading ? gt`Loading native sessions…` : gt`Open native session`,
    icon: <HistoryIcon className={ITEM_ICON_CLASS} />,
    disabled: loading,
    keepOpen: true,
    run: openPicker,
  };
}
