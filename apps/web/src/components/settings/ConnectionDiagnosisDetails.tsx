import { useAtomValue } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionDiagnosis,
  connectionDiagnosisText,
  connectionRoutes,
  hasRelayRoute,
  presentConnectionDiagnosis,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import type { MessageResolver } from "~/i18n/messages";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { APP_VERSION } from "~/branding";
import { environmentCatalog } from "~/connection/catalog";
import { type EnvironmentPresentation, useRelayEnvironmentDiscovery } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";

const HOST_HEALTH_TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

/**
 * What failed on the way to an environment, or null while it is connected, off,
 * or has not failed. Reads the supervisor state itself so callers that only need
 * the headline do not re-render on every attempt.
 */
export function useConnectionDiagnosis(environment: EnvironmentPresentation) {
  const m = useMessages();
  const environmentId = environment.environmentId;
  const state = AsyncResult.getOrElse(
    useAtomValue(environmentCatalog.stateAtom(environmentId)),
    () => AVAILABLE_CONNECTION_STATE,
  );
  const relayStatus = useRelayEnvironmentDiscovery().environments.get(environmentId)?.status;
  const routes = connectionRoutes(environment.entry);
  const relayOnly = routes.length === 1 && hasRelayRoute(environment.entry);
  const phase = environment.connection.phase;
  const diagnosis =
    environment.entry.enabled && phase !== "connected" && phase !== "unsupported"
      ? presentConnectionDiagnosis(
          {
            hostLabel: environment.label,
            state,
            via: relayOnly ? "relay" : "direct",
            // With a direct route as well, the relay's health says nothing about the route in use.
            relayStatus: relayOnly ? Option.getOrNull(relayStatus ?? Option.none()) : null,
            clientVersion: APP_VERSION,
            serverVersion: environment.serverConfig?.environment.serverVersion,
          },
          m,
        )
      : null;
  return { diagnosis, state, relayOnly };
}

/** The failure headline alone, for banners outside Settings. */
export function ConnectionDiagnosisHeadline({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  return useConnectionDiagnosis(environment).diagnosis?.headline ?? null;
}

const HOP_MARK = { ok: "✓", failed: "✕", unchecked: "–" } as const;
const HOP_NOTE = {
  ok: "",
  failed: msg({ context: "connection hop status" })`Failed`,
  unchecked: msg("Not checked"),
} as const;

/** Ticks once per second, and only while a retry is scheduled, so the list around it does not re-render. */
function RetryCountdown({ retryAt }: { readonly retryAt: number }) {
  const gt = useGT();
  return useDeadlinePassed(retryAt) ? gt`retrying` : <RetryCountdownTicker retryAt={retryAt} />;
}

function RetryCountdownTicker({ retryAt }: { readonly retryAt: number }) {
  const gt = useGT();
  const seconds = Math.ceil((retryAt - useNowSecond()) / 1_000);
  return <>{seconds > 0 ? gt`retrying in ${{ seconds }}s` : gt`retrying`}</>;
}

/** The collapsed failure: the full headline, then the retry state and a Details toggle. */
export function ConnectionDiagnosisSummary({
  diagnosis,
  retryAt,
  attempt,
  expanded,
  onToggle,
}: {
  readonly diagnosis: ConnectionDiagnosis;
  readonly retryAt: number | null;
  readonly attempt: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <div className="text-xs">
      <p className="text-destructive">{diagnosis.headline}</p>
      <p className="flex flex-wrap items-center gap-1 text-muted-foreground">
        {retryAt !== null ? <RetryCountdown retryAt={retryAt} /> : null}
        {retryAt !== null && attempt > 0 ? <span aria-hidden>·</span> : null}
        {attempt > 0 ? (
          <span>
            <T>
              attempt <Var>{attempt}</Var>
            </T>
          </span>
        ) : null}
        {retryAt !== null || attempt > 0 ? <span aria-hidden>·</span> : null}
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="inline-flex items-center gap-0.5 rounded-sm outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <T>Details</T>
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 transition-transform duration-150 motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
        </button>
      </p>
    </div>
  );
}

/** Hops in order, what to try, the facts, and the actions. */
export function ConnectionDiagnosisPanel({
  environmentId,
  hostLabel,
  diagnosis,
  onRetry,
  onAddRoute,
}: {
  readonly environmentId: EnvironmentId;
  readonly hostLabel: string;
  readonly diagnosis: ConnectionDiagnosis;
  readonly onRetry: () => void;
  readonly onAddRoute: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "connection diagnostics",
      unavailableMessage: msg("Clipboard API is unavailable while copying connection diagnostics."),
      failureMessage: msg("Failed to copy connection diagnostics to the clipboard."),
    },
    onError: (error) =>
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy diagnostics`,
          description: error.message,
        }),
      ),
  });
  return (
    <div className="mt-2 grid gap-3 border-t border-border/50 pt-2 text-xs">
      <ol className="grid gap-0.5">
        {diagnosis.hops.map((hop) => (
          <li
            key={hop.hop}
            className={cn(
              "flex gap-2",
              hop.result === "failed" ? "text-destructive" : "text-muted-foreground",
            )}
          >
            <span aria-hidden className="w-3 text-center">
              {HOP_MARK[hop.result]}
            </span>
            <span className={cn(hop.result === "ok" && "text-foreground")}>{hop.label}</span>
            <span>{m(HOP_NOTE[hop.result])}</span>
          </li>
        ))}
      </ol>
      <div>
        <p className="font-medium text-foreground">
          <T>What to try</T>
        </p>
        <ol className="list-decimal pl-4 text-muted-foreground">
          {diagnosis.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {diagnosis.moreInfoUrl ? (
          <a
            href={diagnosis.moreInfoUrl}
            target="_blank"
            rel="noreferrer"
            className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            <T>More info</T>
          </a>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 font-mono text-muted-foreground">
        {diagnosis.facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd className="break-all text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      <HostHealthSnapshotDetails environmentId={environmentId} hostLabel={hostLabel} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="xs" variant="outline" onClick={onRetry}>
          <T>Retry now</T>
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            const text = connectionDiagnosisText(hostLabel, diagnosis);
            copyToClipboard(text, undefined);
          }}
        >
          <T>Copy diagnostics</T>
        </Button>
        {onAddRoute ? (
          <Button type="button" size="xs" variant="outline" onClick={onAddRoute}>
            <T>Add direct route</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function HostHealthSnapshotDetails({
  environmentId,
  hostLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly hostLabel: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const observation = useAtomValue(serverEnvironment.hostHealthLatest(environmentId));
  const now = useNowSecond();
  if (observation === null) {
    return (
      <section className="grid gap-1 border-t border-border/50 pt-2 text-xs">
        <h3 className="font-medium text-foreground">
          <T>Host health</T>
        </h3>
        <p className="text-muted-foreground">
          <T>No host-health snapshot has arrived yet.</T>
        </p>
      </section>
    );
  }

  const { snapshot } = observation;
  const previous = observation.previousSnapshot;
  const currentStall = snapshot.currentStall;
  const hostRebooted =
    previous !== null &&
    previous.hostBootId !== null &&
    snapshot.hostBootId !== null &&
    previous.hostBootId !== snapshot.hostBootId;
  const serverRestarted =
    previous !== null && previous.serverInstanceId !== snapshot.serverInstanceId;
  const previousStalls = previous?.completedStalls ?? [];
  const completedStall =
    snapshot.completedStalls.find(
      (stall) =>
        !previousStalls.some(
          (previousStall) =>
            previousStall.startedAt === stall.startedAt &&
            previousStall.durationMs === stall.durationMs,
        ),
    ) ?? null;
  const underPressure =
    (snapshot.pressure.io.someAvg10Percent ?? 0) > 40 ||
    (snapshot.eventLoopDelayP99Ms ?? 0) > 1_000;
  const sampledAt = HOST_HEALTH_TIME_FORMATTER.format(snapshot.sampledAt);
  const ioPressure = snapshot.pressure.io.someAvg10Percent;
  const ioPressurePercent = ioPressure === null ? null : Math.round(ioPressure);
  const eventLoopDelay =
    snapshot.eventLoopDelayP99Ms === null ? null : durationLabel(snapshot.eventLoopDelayP99Ms);
  const writer = snapshot.diskWriters[0];
  const writerActor = writer === undefined ? null : diskActorLabel(writer);
  const writerRate =
    writer === undefined ? null : throughputLabel(writer.bytes, snapshot.sampleWindowMs, messages);
  const reader = snapshot.diskReaders[0];
  const readerActor = reader === undefined ? null : diskActorLabel(reader);
  const readerRate =
    reader === undefined ? null : throughputLabel(reader.bytes, snapshot.sampleWindowMs, messages);
  const stallReason =
    currentStall === null ? null : (currentStall.wchan ?? currentStall.state ?? "blocked");
  const stallDuration = currentStall === null ? null : durationLabel(currentStall.durationMs);
  const completedStallDuration =
    completedStall === null ? "" : durationLabel(completedStall.durationMs);
  const headline =
    currentStall !== null
      ? gt`${{ hostLabel }} is currently blocked in its main thread.`
      : hostRebooted
        ? gt`${{ hostLabel }} rebooted at ${{ sampledAt }}.`
        : serverRestarted
          ? gt`The server on ${{ hostLabel }} restarted at ${{ sampledAt }}.`
          : completedStall !== null
            ? gt`The server on ${{ hostLabel }} was blocked for ${{ completedStallDuration }}.`
            : underPressure
              ? gt`${{ hostLabel }} is under host pressure.`
              : gt`No host pressure or blocked server was detected in the latest sample.`;
  const ageSeconds = Math.max(0, Math.floor((now - observation.receivedAt) / 1_000));
  const evidence: Array<string> = [
    gt`Sampled at ${{ sampledAt }}. Beacon received ${{ ageSeconds }} seconds ago.`,
  ];
  if (ioPressurePercent !== null) {
    evidence.push(gt`I/O pressure: ${{ ioPressurePercent }}% (some avg10).`);
  }
  if (eventLoopDelay !== null) evidence.push(gt`Event-loop p99: ${{ eventLoopDelay }}.`);
  if (writerActor !== null && writerRate !== null) {
    evidence.push(gt`Top writer: ${{ writerActor }} at ${{ writerRate }}.`);
  }
  if (readerActor !== null && readerRate !== null) {
    evidence.push(gt`Top reader: ${{ readerActor }} at ${{ readerRate }}.`);
  }
  const dStateTasks = snapshot.dStateTasks;
  evidence.push(gt`Uninterruptible tasks: ${{ dStateTasks }}.`);
  if (stallReason !== null && stallDuration !== null) {
    evidence.push(gt`Main-thread stall: ${{ stallReason }}, ${{ stallDuration }}.`);
  }

  return (
    <section className="grid gap-1 border-t border-border/50 pt-2 text-xs">
      <h3 className="font-medium text-foreground">
        <T>Host health</T>
      </h3>
      <p className="font-medium text-foreground">{headline}</p>
      <ul className="space-y-0.5 text-muted-foreground">
        {evidence.slice(0, 6).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

function durationLabel(milliseconds: number): string {
  return milliseconds >= 1_000
    ? `${(milliseconds / 1_000).toFixed(1)} s`
    : `${Math.round(milliseconds)} ms`;
}

function throughputLabel(bytes: number, sampleWindowMs: number, resolve: MessageResolver): string {
  if (sampleWindowMs <= 0) return `${bytes} B`;
  const kibibytesPerSecond = Math.round((bytes * 1_000) / sampleWindowMs / 1_024);
  return resolve(msg`${{ kibibytesPerSecond }} KiB/s`);
}

function diskActorLabel(item: {
  readonly pid: number | null;
  readonly comm: string;
  readonly unit: string | null;
}): string {
  if (item.unit !== null) {
    return item.pid === null ? item.unit : `${item.unit} · ${item.comm}`;
  }
  return item.pid === null ? item.comm : `${item.comm} (pid ${item.pid})`;
}
