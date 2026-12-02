import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadAwaitsAdoption,
  threadHandoffClosesComposer,
} from "@t3tools/client-runtime/state/peerLinks";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, MonitorUpIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useConnectedEnvironmentIds } from "~/state/environments";
import {
  canMoveThreadsAtom,
  dismissedThreadHandoffsAtom,
  openThreadHandoffDialog,
  threadHandoffEnvironment,
} from "~/state/threadHandoff";
import { useAtomCommand } from "~/state/use-atom-command";
import { linkedThreadRouteParams } from "../../linkedThreadSurface";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

type HandoffShell = Pick<EnvironmentThreadShell, "environmentId" | "id" | "handoff" | "linkOrigin">;

export function threadHandoffSendBlockReason(
  shell: Pick<EnvironmentThreadShell, "handoff"> | null | undefined,
): string | null {
  const handoff = shell?.handoff ?? undefined;
  if (!threadHandoffClosesComposer(handoff)) return null;
  return handoff.state === "departing"
    ? `Moving to ${handoff.label}`
    : `Continues on ${handoff.label}`;
}

/** Follows a moved thread into its own environment or its linked read-only route. */
export function ThreadHandoffFollower({ shell }: { readonly shell: HandoffShell | null }) {
  const connected = useConnectedEnvironmentIds();
  const handoff = shell?.handoff;
  if (shell === null || handoff?.state !== "departed") return null;
  const target = scopeThreadRef(handoff.environmentId, handoff.threadId);
  return connected.includes(handoff.environmentId) ? (
    <Navigate to="/$environmentId/$threadId" params={buildThreadRouteParams(target)} replace />
  ) : (
    <Navigate
      to="/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId"
      params={linkedThreadRouteParams({
        viaEnvironmentId: shell.environmentId,
        environmentId: target.environmentId,
        threadId: target.threadId,
      })}
      search={{ connect: true }}
      replace
    />
  );
}

export function useThreadHandoffBannerItem(
  shell: HandoffShell | null | undefined,
): ComposerBannerStackItem | null {
  const navigate = useNavigate();
  const cancel = useAtomCommand(threadHandoffEnvironment.cancel, { reportFailure: false });
  const adopt = useAtomCommand(threadHandoffEnvironment.adopt, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const connected = useConnectedEnvironmentIds();
  const dismissed = useAtomValue(dismissedThreadHandoffsAtom);
  const environmentId = shell?.environmentId ?? null;
  const canMove = useAtomValue(canMoveThreadsAtom(environmentId));
  const canAdopt = useAtomValue(threadHandoffEnvironment.adopt.permissionAtom(environmentId));
  const handoff = shell?.handoff ?? null;

  if (shell != null && handoff === null && threadAwaitsAdoption(shell)) {
    return {
      id: `thread-handoff:${shell.id}:adopt`,
      variant: "info",
      icon: <MonitorUpIcon />,
      title: "This thread was moved here over a limited link",
      description: "Make it a normal thread before using this machine's links.",
      ...(canAdopt
        ? {
            actions: (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void adopt({
                    environmentId: shell.environmentId,
                    input: { threadId: shell.id },
                  }).then((result) => {
                    setBusy(false);
                    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
                    const error = squashAtomCommandFailure(result);
                    toastManager.add(
                      stackedThreadToast({
                        type: "error",
                        title: "Could not make it a normal thread",
                        ...(error instanceof Error ? { description: error.message } : {}),
                      }),
                    );
                  });
                }}
              >
                Make it a normal thread
              </Button>
            ),
          }
        : {}),
    };
  }
  if (shell == null || handoff === null) return null;
  const id = `thread-handoff:${shell.id}:${handoff.handoffId}:${handoff.state}`;
  if (handoff.state === "pending") {
    return {
      id,
      variant: "info",
      icon: <MonitorUpIcon />,
      title: `Moving to ${handoff.label} when this turn ends`,
      description: "Sending a message keeps it here instead.",
      actions: (
        <Button
          size="xs"
          variant="ghost"
          disabled={busy || !canMove}
          onClick={() => {
            setBusy(true);
            void cancel({ environmentId: shell.environmentId, input: { threadId: shell.id } }).then(
              (result) => {
                setBusy(false);
                if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
                const error = squashAtomCommandFailure(result);
                toastManager.add(
                  stackedThreadToast({
                    type: "error",
                    title: "Could not cancel the move",
                    ...(error instanceof Error ? { description: error.message } : {}),
                  }),
                );
              },
            );
          }}
        >
          Keep it here
        </Button>
      ),
    };
  }
  if (handoff.state === "departing") {
    return {
      id,
      variant: "info",
      icon: <MonitorUpIcon />,
      title: `Moving to ${handoff.label}…`,
    };
  }
  if (handoff.state === "departed") {
    const target = scopeThreadRef(handoff.environmentId, handoff.threadId);
    return {
      id,
      variant: "info",
      icon: <MonitorUpIcon />,
      title: `This thread continues on ${handoff.label}`,
      description: "This copy is read-only.",
      actions: (
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            void (connected.includes(handoff.environmentId)
              ? navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(target),
                })
              : navigate({
                  to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
                  params: linkedThreadRouteParams({
                    viaEnvironmentId: shell.environmentId,
                    environmentId: target.environmentId,
                    threadId: target.threadId,
                  }),
                }))
          }
        >
          Open on {handoff.label}
          <ArrowUpRightIcon />
        </Button>
      ),
    };
  }
  if (dismissed.has(handoff.handoffId)) return null;
  return {
    id,
    variant: "error",
    icon: <TriangleAlertIcon />,
    title: `Could not move to ${handoff.label}`,
    description: handoff.lastError,
    ...(canMove
      ? {
          actions: (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => openThreadHandoffDialog(scopeThreadRef(shell.environmentId, shell.id))}
            >
              Try again
            </Button>
          ),
        }
      : {}),
    dismissLabel: "Dismiss",
    onDismiss: () =>
      appAtomRegistry.set(dismissedThreadHandoffsAtom, new Set([...dismissed, handoff.handoffId])),
  };
}
