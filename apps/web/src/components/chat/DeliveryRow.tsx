import { secondTick } from "@t3tools/client-runtime/clock";
import {
  formatWorkingDurationLabel,
  workingDurationShownMs,
} from "@t3tools/client-runtime/state/models";
import { useGT, useMessages } from "gt-react";
import { use, useState, useSyncExternalStore } from "react";

import { useDeadlinePassed } from "~/hooks/useDeadline";
import { cn } from "~/lib/utils";
import { useDebouncedValue } from "~/state/queries";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { GlyphSwap } from "./GlyphSwap";
import { WaitClockGlyph } from "./NativeWaitingPane";
import { ProviderStartingIcon, useProviderName } from "./ProviderStartingIcon";
import { LiveActivityRow } from "./TimelineWorkGroupRows";
import { TimelineRowActivityCtx, TimelineRowCtx } from "./timelineRowContext";

/** Most agents answer sooner than the line can be read. */
const SLOW_DELIVERY_MS = 900;
const PASSING_STEP_MS = 400;
/** A started agent takes the message in a moment, and its first work replaces the line. */
const STARTED_STEP_MS = 1500;
const noTicks = () => () => {};
/** From here on the wait is counted, which shows that it goes on. */
const COUNTED_DELIVERY_MS = 3_000;
/** From here on the wait itself is news, and is explained. */
const LONG_DELIVERY_MS = 8_000;

/** How long a message has waited, once that is worth a number. */
function useWaitedFor(startedAt: number) {
  const messages = useMessages();
  const counted = useDeadlinePassed(startedAt + COUNTED_DELIVERY_MS);
  // The last tick can be from before the count began, and would show the second before it.
  const shownMs = useSyncExternalStore(counted ? secondTick.subscribe : noTicks, () =>
    counted
      ? workingDurationShownMs(Math.max(COUNTED_DELIVERY_MS, secondTick.getSnapshot() - startedAt))
      : null,
  );
  return shownMs === null ? null : formatWorkingDurationLabel(shownMs, messages);
}

/** Where a sent message is, until its agent has it: with the app, the server or a starting agent. */
export function DeliveryRow({
  rowId,
  startedAt,
  saved,
  delay,
}: {
  readonly rowId: string;
  readonly startedAt: number;
  /** The server has the message. What is left to wait for is the agent. */
  readonly saved: boolean;
  readonly delay: number;
}) {
  const gt = useGT();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const { agent, providerStarting, providerStartingLabel } = use(TimelineRowActivityCtx);
  const waitingOn = saved ? (providerStarting ?? agent) : null;
  const agentName = useProviderName(activeThreadEnvironmentId, waitingOn);
  const long = useDeadlinePassed(startedAt + LONG_DELIVERY_MS);
  const [wait] = useState(() => Math.max(delay, startedAt + SLOW_DELIVERY_MS - Date.now()));
  // A step on the way that is over in a moment would only flicker.
  const label = useDebouncedValue(
    waitingOn === null
      ? long
        ? gt`Still sending`
        : gt`Sending`
      : (providerStartingLabel ?? gt`Waiting for ${{ agent: agentName }}`),
    providerStartingLabel === null ? STARTED_STEP_MS : PASSING_STEP_MS,
  );
  const stage = useDebouncedValue(waitingOn === null ? "clock" : "agent", PASSING_STEP_MS);
  const explanation = !long
    ? null
    : waitingOn === null
      ? gt`The server has not confirmed this message. Check the connection before you send it again.`
      : gt`Your message is saved. ${{ agent: agentName }} has not picked it up yet.`;
  const waited = useWaitedFor(startedAt);
  return (
    <div
      className="response-enter flex h-9 items-start text-sm leading-relaxed text-muted-foreground"
      style={{ animationDelay: `${wait}ms` }}
      data-timeline-row-id={rowId}
      data-timeline-row-kind="thinking"
      data-delivery=""
      onAnimationStart={({ target, currentTarget }) => {
        if (target === currentTarget) currentTarget.dataset.delivery = "shown";
      }}
    >
      {/* The line counts, which would be read out every second. */}
      <span role="status" className="sr-only">
        {label}
      </span>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            tabIndex={explanation === null ? -1 : 0}
            className={cn(
              "min-w-0 rounded-md text-start",
              explanation === null ? "cursor-default" : "cursor-help",
            )}
          />
        }
        disabled={explanation === null}
        label={explanation ?? label}
      >
        <LiveActivityRow
          label={waited === null ? label : `${label} ${waited}`}
          iconName="brain"
          iconNode={
            <GlyphSwap
              state={stage}
              className="flex size-4 items-center justify-center"
              render={(state) =>
                state === "agent" && waitingOn !== null ? (
                  <ProviderStartingIcon
                    environmentId={activeThreadEnvironmentId}
                    instanceId={waitingOn.instanceId}
                    driver={waitingOn.driver}
                  />
                ) : (
                  <WaitClockGlyph className="size-4" />
                )
              }
            />
          }
          active
          shimmer
        />
      </SharedTooltipTrigger>
    </div>
  );
}
