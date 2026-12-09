import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  type HostPressureLevel,
  type HostResourcesSnapshot,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useState, useSyncExternalStore } from "react";

import { formatBytes } from "../../lib/formatBytes";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("thread-details:machine-load:idle"));

function subscribeDocumentVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function readDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const readServerDocumentVisible = () => true;

type Tone = "error" | "warning" | null;

const toneOf = (level: HostPressureLevel | undefined): Tone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

const percent = (fraction: number) => Math.round(Math.max(0, Math.min(1, fraction)) * 100);

function MachineLoadRow(props: {
  readonly label: string;
  readonly value: string;
  readonly fill: number | null;
  readonly tone: Tone;
}) {
  const fillClass =
    props.tone === "error"
      ? "bg-destructive"
      : props.tone === "warning"
        ? "bg-warning"
        : "bg-primary";
  return (
    <div className="grid grid-cols-[auto_minmax(1.5rem,1fr)_auto] items-center gap-x-3 gap-y-1 text-xs">
      <span className="text-muted-foreground">{props.label}</span>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        {props.fill === null ? null : (
          <div className={`h-full ${fillClass}`} style={{ width: `${props.fill}%` }} />
        )}
      </div>
      <span className="text-right whitespace-nowrap tabular-nums">{props.value}</span>
    </div>
  );
}

export function ThreadDetailsMachineLoad({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const documentVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    readDocumentVisible,
    readServerDocumentVisible,
  );
  const result = useAtomValue(
    documentVisible
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  const sample = result._tag === "Success" ? result.value : null;
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  useEffect(() => {
    if (!connected && sample !== null) setStaleSample(sample);
  }, [connected, sample]);
  if (!connected || sample === null || sample === staleSample) return null;

  const usedMemory = sample.totalMemoryBytes - sample.availableMemoryBytes;
  const diskFree = sample.diskFreeBytes ?? null;
  const diskTotal = sample.diskTotalBytes ?? null;
  const cpuTone = toneOf(pressure?.cpu);
  const cpuPercent = sample.cpuUtilization === null ? null : percent(sample.cpuUtilization);

  return (
    <ThreadDetailsSection
      headingId="thread-details-machine-load-heading"
      title="Machine load"
      showHeading={false}
    >
      <div className="flex flex-col gap-2">
        <MachineLoadRow
          label="CPU"
          fill={cpuPercent}
          tone={cpuTone}
          value={cpuPercent === null ? "Unavailable" : `${cpuPercent}%`}
        />
        <MachineLoadRow
          label="Memory"
          fill={sample.totalMemoryBytes > 0 ? percent(usedMemory / sample.totalMemoryBytes) : null}
          tone={toneOf(pressure?.memory)}
          value={`${formatBytes(usedMemory)} / ${formatBytes(sample.totalMemoryBytes)}`}
        />
        {diskFree !== null && diskTotal !== null && diskTotal > 0 ? (
          <MachineLoadRow
            label="Disk"
            fill={percent((diskTotal - diskFree) / diskTotal)}
            tone={toneOf(pressure?.disk)}
            value={`${formatBytes(diskFree)} free`}
          />
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
