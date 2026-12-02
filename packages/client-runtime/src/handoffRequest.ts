import type {
  AuthMcpClientAccess,
  EnvironmentId,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";

import type { LinkableMachine } from "./linkRequest.ts";

export type HandoffRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "handoff_request" }
>;

export type HandoffRequestDisplay =
  | { readonly kind: "pending" }
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | { readonly kind: "answered"; readonly accepted: boolean; readonly label: string };

export function handoffRequestDisplay(
  item: Pick<HandoffRequestItem, "handoffStatus" | "acceptedLabel">,
  visibility: "local" | "inherited" | "synthetic",
): HandoffRequestDisplay {
  switch (item.handoffStatus) {
    case "pending":
      return visibility === "local"
        ? { kind: "pending" }
        : { kind: "pending-elsewhere", label: "Waiting in the original thread" };
    case "accepted":
      return {
        kind: "answered",
        accepted: true,
        label: item.acceptedLabel === undefined ? "Accepted" : `Accepted for ${item.acceptedLabel}`,
      };
    case "declined":
      return { kind: "answered", accepted: false, label: "Declined" };
    case "cancelled":
      return { kind: "answered", accepted: false, label: "Closed" };
  }
}

/** What a link made from the move card lets agents here do there, until the user picks. */
export const HANDOFF_LINK_DEFAULT_ACCESS: AuthMcpClientAccess = "approval-required";

/** Machines the thread's environment has no link to yet, which this client can link and reach. */
export const handoffLinkCandidates = (
  machines: ReadonlyArray<LinkableMachine>,
): ReadonlyArray<LinkableMachine> =>
  machines.filter((machine) => !machine.linked && machine.connected && machine.urls.length > 0);

/** The card's initial target: the user's pick or the agent's suggestion, if it can take the thread. */
export const handoffRequestTarget = <
  Option extends {
    readonly environmentId: EnvironmentId;
    readonly reason: string | null;
    readonly projectSelectionRequired?: boolean;
  },
>(
  options: ReadonlyArray<Option>,
  wanted: EnvironmentId | null | undefined,
): Option | undefined =>
  options.find(
    (option) =>
      option.environmentId === wanted &&
      (option.reason === null || option.projectSelectionRequired),
  );
