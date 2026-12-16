import { useEffect, useRef } from "react";

import { msg, part, plural, useGT } from "gt-react";

import { m } from "../i18n/messages";
import { type SlowRpcAckRequest, useSlowRpcAckRequests } from "../rpc/requestLatencyState";
import { toastManager } from "./ui/toast";

type ToastId = Exclude<Parameters<typeof toastManager.close>[0], undefined>;

function describeSlowRequests(requests: ReadonlyArray<SlowRpcAckRequest>): string {
  const count = requests.length;
  const thresholdSeconds = Math.round(
    Math.min(...requests.map((request) => request.thresholdMs)) / 1000,
  );

  return m(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} request waiting longer than ${thresholdSeconds}s.`,
        other: part`${{ count }} requests waiting longer than ${thresholdSeconds}s.`,
      },
    )}`,
  );
}

function SlowRequestDetails({ requests }: { requests: ReadonlyArray<SlowRpcAckRequest> }) {
  const gt = useGT();
  return (
    <ul className="space-y-2.5 text-xs text-muted-foreground">
      {requests.map((request) => (
        <li
          className="min-w-0 border-border/50 border-b pb-2 last:border-b-0 last:pb-0"
          key={request.requestId}
        >
          <div className="wrap-break-word font-medium text-foreground">{request.tag}</div>
          <div className="mt-0.5 text-3xs opacity-75">
            {gt`Started ${new Date(request.startedAt).toLocaleTimeString()}`}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function SlowRpcRequestToastCoordinator() {
  const slowRequests = useSlowRpcAckRequests();
  const toastIdRef = useRef<ToastId | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the global toast manager in sync with active slow RPCs.
  useEffect(() => {
    if (slowRequests.length === 0) {
      if (toastIdRef.current !== null) {
        toastManager.close(toastIdRef.current);
        toastIdRef.current = null;
      }
      return;
    }

    const nextToast = {
      data: {
        expandableContent: <SlowRequestDetails requests={slowRequests} />,
        expandableDescriptionTrigger: true,
        expandableLabels: { collapse: m(msg("Hide requests")), expand: m(msg("Show requests")) },
      },
      description: describeSlowRequests(slowRequests),
      timeout: 0,
      title: m(msg("Some requests are slow")),
      type: "warning" as const,
    };

    if (toastIdRef.current === null) {
      toastIdRef.current = toastManager.add(nextToast);
    } else {
      toastManager.update(toastIdRef.current, nextToast);
    }
  }, [slowRequests]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the manager-owned toast when its coordinator unmounts.
  useEffect(
    () => () => {
      if (toastIdRef.current !== null) toastManager.close(toastIdRef.current);
    },
    [],
  );

  return null;
}
