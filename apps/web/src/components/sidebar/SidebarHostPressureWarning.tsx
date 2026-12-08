import { useAtomValue } from "@effect/atom-react";
import { type HostPressureKind, severeHostPressureKinds } from "@t3tools/contracts";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import {
  HostPressureDismissals,
  canHideHostPressureUntilClear,
  hideHostPressure,
  shownHostPressureKinds,
  type ShownHostPressure,
  type HostPressureDismissals as HostPressureDismissalsType,
} from "@t3tools/client-runtime/host-pressure-dismissals";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useServerConfigs } from "../../state/entities";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";

const DISMISSALS_KEY = "t3code:host-pressure-dismissals:v1";

const KIND_LABEL: Record<HostPressureKind, string> = {
  memory: "memory",
  disk: "disk",
  cpu: "CPU",
  io: "I/O",
};

export function SidebarHostPressureWarning() {
  const configs = useServerConfigs();
  const pressures = useAtomValue(environmentHostPressureAtom);
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) =>
      new Set(
        Array.from(presentations.entries())
          .filter(([, presentation]) => presentation.connection.phase === "connected")
          .map(([environmentId]) => environmentId),
      ),
  );
  const [dismissals, setDismissals] = useLocalStorage(
    DISMISSALS_KEY,
    [] as HostPressureDismissalsType,
    HostPressureDismissals,
  );
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const targets: ReadonlyArray<ShownHostPressure> = Array.from(configs.keys()).flatMap(
    (environmentId) => {
      const pressure = pressures.get(environmentId);
      if (
        !connected.has(environmentId) ||
        pressure === undefined ||
        severeHostPressureKinds(pressure).length === 0
      ) {
        return [];
      }
      const target = { environmentId, pressure };
      const kinds = shownHostPressureKinds(dismissals, target, now);
      return kinds.length > 0 ? [{ ...target, kinds }] : [];
    },
  );
  if (targets.length === 0) return null;

  const kinds = Array.from(new Set(targets.flatMap((target) => target.kinds)));
  const label = kinds.map((kind) => KIND_LABEL[kind]).join(", ");
  const hide = (duration: "untilClear" | "hour") =>
    setDismissals((current) => hideHostPressure(current, targets, duration, Date.now()));
  const untilClear = canHideHostPressureUntilClear(targets);

  return (
    <div className="flex min-w-0 items-center gap-1 rounded-md border border-warning/35 bg-warning/8 px-2 py-1 text-warning">
      <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span
        className="min-w-0 flex-1 truncate text-[11px] leading-tight"
        title={`High machine load: ${label}`}
      >
        High load: {label}
        {targets.length > 1 ? ` · ${targets.length} machines` : ""}
      </span>
      <button
        type="button"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-warning"
        aria-label={
          untilClear
            ? "Dismiss until machine load clears"
            : "Hide machine load warning for one hour"
        }
        title={untilClear ? "Dismiss until machine load clears" : "Hide for one hour"}
        onClick={() => hide(untilClear ? "untilClear" : "hour")}
      >
        <XIcon className="size-3" aria-hidden="true" />
      </button>
    </div>
  );
}
