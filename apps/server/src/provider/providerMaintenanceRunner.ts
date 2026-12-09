import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ServerProviderUpdateError,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUpdatedPayload,
  type ServerProviderUpdateState,
} from "@t3tools/contracts";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeUtil from "node:util";

import * as ModelManifest from "./ModelManifest.ts";
import { resolveProviderCompatibility } from "./providerCompatibility.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import { makeProviderMaintenanceCommandCoordinator } from "./providerMaintenanceCommandCoordinator.ts";
import {
  enrichProviderSnapshotWithVersionAdvisory,
  invalidateLatestProviderVersion,
  makeTargetedProviderUpdateAction,
  resolveLatestProviderVersion,
  type ProviderMaintenanceCommandAction,
  ProviderVersionCache,
} from "./providerMaintenance.ts";
import type { ProviderMaintenanceCapabilities } from "./providerMaintenance.ts";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
const isServerProviderUpdateError = Schema.is(ServerProviderUpdateError);

const UPDATE_TIMEOUT_MS = 5 * 60_000;
const UPDATE_OUTPUT_MAX_BYTES = 10_000;
// Every progress publish resends the provider list to each client, so the
// installer's output is sampled rather than forwarded line by line.
const UPDATE_PROGRESS_INTERVAL = Duration.seconds(1);
const UPDATE_PROGRESS_MAX_LENGTH = 200;
// An installer may write for minutes without a line ending; only its tail matters.
const UPDATE_PARTIAL_LINE_MAX_LENGTH = 4_096;

export interface ProviderMaintenanceCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export interface ProviderMaintenanceRunnerShape {
  readonly updateProvider: (
    target:
      | ProviderDriverKind
      | {
          readonly provider: ProviderDriverKind;
          readonly instanceId?: ProviderInstanceId | undefined;
          readonly targetVersion?: string | undefined;
        },
  ) => Effect.Effect<ServerProviderUpdatedPayload, ServerProviderUpdateError>;
}

export class ProviderMaintenanceRunner extends Context.Service<
  ProviderMaintenanceRunner,
  ProviderMaintenanceRunnerShape
>()("t3/provider/providerMaintenanceRunner") {}

class ProviderMaintenanceCommandError extends Data.TaggedError("ProviderMaintenanceCommandError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

interface VerifiedProviderRefresh {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly verifiedProviders: ReadonlyArray<ServerProvider>;
  readonly advisoryEnriched: boolean;
}

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const runProviderMaintenanceCommandWithSpawner = Effect.fn("ProviderMaintenanceRunner.runCommand")(
  function* (input: {
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env?: NodeJS.ProcessEnv;
    readonly onProgress?: (line: string) => Effect.Effect<void>;
  }) {
    const collectCommandResult = Effect.fn("ProviderMaintenanceRunner.collectCommandResult")(
      function* () {
        // Resolve the executable for the host platform before spawning. On
        // Windows the update tools are batch shims (e.g. `npm` -> `npm.cmd`),
        // which a bare ChildProcess.spawn cannot launch (spawn npm ENOENT);
        // resolveSpawnCommand finds the real `.cmd` and routes it through the
        // shell. On Linux/macOS (incl. the WSL backend) this is a no-op.
        const resolved = yield* resolveSpawnCommand(input.command, input.args);
        const child = yield* input.spawner
          .spawn(
            ChildProcess.make(resolved.command, resolved.args, {
              shell: resolved.shell,
              ...(input.env ? { env: input.env, extendEnv: true } : {}),
            }),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderMaintenanceCommandError({
                  message: `Failed to run update command ${input.command}: ${cause.message}`,
                  cause,
                }),
            ),
          );
        yield* Effect.addFinalizer(() => child.kill().pipe(Effect.ignore));

        // Holds the newest output line not yet reported; the sampler takes it.
        const pendingProgress = yield* Ref.make<string | null>(null);
        const onProgress = input.onProgress;
        if (onProgress) {
          yield* Ref.getAndSet(pendingProgress, null).pipe(
            Effect.flatMap((line) => (line === null ? Effect.void : onProgress(line))),
            Effect.repeat(Schedule.spaced(UPDATE_PROGRESS_INTERVAL)),
            Effect.forkScoped,
          );
        }
        const trackProgress = <E>(stream: Stream.Stream<Uint8Array, E>) => {
          if (!onProgress) {
            return stream;
          }
          const decoder = new TextDecoder();
          let partialLine = "";
          return stream.pipe(
            Stream.tap((chunk) => {
              const split = splitOutputLines(partialLine, decoder.decode(chunk, { stream: true }));
              partialLine = split.partialLine;
              // A progress bar that redraws with a leading `\r` keeps its newest
              // frame unterminated, so that frame is the latest status.
              const line =
                toProgressLine(split.partialLine) ??
                split.lines.map(toProgressLine).findLast((value) => value !== null);
              return line ? Ref.set(pendingProgress, line) : Effect.void;
            }),
          );
        };

        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            collectUint8StreamText({
              stream: trackProgress(child.stdout),
              maxBytes: UPDATE_OUTPUT_MAX_BYTES,
            }),
            collectUint8StreamText({
              stream: trackProgress(child.stderr),
              maxBytes: UPDATE_OUTPUT_MAX_BYTES,
            }),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderMaintenanceCommandError({
                message: cause instanceof Error ? cause.message : "Update command failed to run.",
                cause,
              }),
          ),
        );

        return {
          stdout: stdout.text,
          stderr: stderr.text,
          exitCode: Number(exitCode),
          timedOut: false,
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
        } satisfies ProviderMaintenanceCommandResult;
      },
    );

    return yield* collectCommandResult().pipe(
      Effect.scoped,
      Effect.timeoutOption(Duration.millis(UPDATE_TIMEOUT_MS)),
      Effect.map((result) =>
        Option.match(result, {
          onSome: (value) => value,
          onNone: () =>
            ({
              stdout: "",
              stderr: "",
              exitCode: null,
              timedOut: true,
              stdoutTruncated: false,
              stderrTruncated: false,
            }) satisfies ProviderMaintenanceCommandResult,
        }),
      ),
    );
  },
);

/**
 * Split a chunk of installer output into complete lines. `\r` ends a line too,
 * so a redrawn progress bar reports its latest frame.
 */
export function splitOutputLines(
  partialLine: string,
  text: string,
): { readonly lines: ReadonlyArray<string>; readonly partialLine: string } {
  const parts = (partialLine + text).replace(/\x1b\[(?:0*1?G|999D)/g, "\r").split(/\r\n|\r|\n/);
  return { partialLine: (parts.pop() ?? "").slice(-UPDATE_PARTIAL_LINE_MAX_LENGTH), lines: parts };
}

/** Turn one raw output line into a short status message, or null if it has no text. */
export function toProgressLine(line: string): string | null {
  if (/\x1b(?:\[[0-9]*)?$/.test(line)) {
    return null;
  }
  const text = NodeUtil.stripVTControlCharacters(line).replace(/\s+/g, " ").trim();
  if (text.length === 0) {
    return null;
  }
  return text.length <= UPDATE_PROGRESS_MAX_LENGTH
    ? text
    : `${text.slice(0, UPDATE_PROGRESS_MAX_LENGTH - 1)}…`;
}

function updateLockKey(capabilities: ProviderMaintenanceCapabilities): string | null {
  return capabilities.update?.lockKey ?? capabilities.managedUpdate?.lockKey ?? null;
}

const MANAGED_UPDATE_SUCCEEDED: ProviderMaintenanceCommandResult = {
  stdout: "",
  stderr: "",
  exitCode: 0,
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
};

/** `claude update` reads better in a status line than the full executable path. */
function describeCommand(command: ProviderMaintenanceCommandAction): string {
  const executable = command.executable.split(/[\\/]/).pop() || command.executable;
  return [executable, ...command.args].join(" ");
}

function trimNullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function truncateText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function commandOutput(result: ProviderMaintenanceCommandResult): string | null {
  const output = trimNullable([result.stderr, result.stdout].filter(Boolean).join("\n\n"));
  if (!output) {
    return null;
  }
  return truncateText(output, UPDATE_OUTPUT_MAX_BYTES);
}

function failureMessage(result: ProviderMaintenanceCommandResult): string {
  if (result.timedOut) {
    return "Update timed out.";
  }
  if (result.exitCode !== null && result.exitCode !== 0) {
    return `Update command exited with code ${result.exitCode}.`;
  }
  return "Update command failed.";
}

function isOutdatedProvider(provider: ServerProvider | undefined): boolean {
  return provider?.versionAdvisory?.status === "behind_latest";
}

function isStillInstalled(provider: ServerProvider): boolean {
  return provider.installed;
}

function installationTargetKey(
  provider: ProviderDriverKind,
  capabilities: ProviderMaintenanceCapabilities,
): string | null {
  const update = capabilities.update;
  if (update !== null) {
    return ["installation", provider, update.lockKey, update.executable, ...update.args].join("\0");
  }
  const managedUpdate = capabilities.managedUpdate;
  return managedUpdate ? ["installation", provider, managedUpdate.lockKey].join("\0") : null;
}

function makeUpdateState(input: {
  readonly status: ServerProviderUpdateState["status"];
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly message: string | null;
  readonly output?: string | null;
}): ServerProviderUpdateState {
  return {
    status: input.status,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    message: input.message,
    output: input.output ?? null,
  };
}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.fn("ProviderMaintenanceRunner.make")(function* () {
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const manifestService = yield* ModelManifest.ModelManifest;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const versionCache = yield* ProviderVersionCache;
  const runMaintenanceCommand = (
    update: ProviderMaintenanceCommandAction,
    onProgress: (line: string) => Effect.Effect<void>,
  ) =>
    runProviderMaintenanceCommandWithSpawner({
      spawner,
      command: update.executable,
      args: update.args,
      onProgress,
      ...(update.env ? { env: update.env } : {}),
    });
  const siblingInstances = Effect.fn("ProviderMaintenanceRunner.siblingInstances")(function* (
    instanceId: ProviderInstanceId,
    provider: ProviderDriverKind,
    matches: (capabilities: ProviderMaintenanceCapabilities) => boolean,
    options?: { readonly enabledOnly?: boolean },
  ) {
    const providers = yield* providerRegistry.getProviders;
    const shared = yield* Effect.forEach(
      providers.filter(
        (candidate) =>
          candidate.instanceId !== instanceId &&
          candidate.driver === provider &&
          (options?.enabledOnly !== true || candidate.enabled),
      ),
      (candidate) =>
        providerRegistry
          .getProviderMaintenanceCapabilitiesForInstance(candidate.instanceId, candidate.driver)
          .pipe(
            Effect.map((capabilities) => (matches(capabilities) ? [candidate.instanceId] : [])),
          ),
      { concurrency: "unbounded" },
    );
    return [instanceId, ...shared.flat()];
  });
  const commandCoordinator = yield* makeProviderMaintenanceCommandCoordinator({
    makeAlreadyRunningError: () =>
      new ServerProviderUpdateError({
        provider: ProviderDriverKind.make("unknown"),
        reason: "An update is already running for this provider.",
      }),
  });

  const verifyFromRefresh = (
    refresh: Effect.Effect<ReadonlyArray<ServerProvider>>,
    provider: ProviderDriverKind,
    maintenanceCapabilities: ProviderMaintenanceCapabilities,
    instanceId: ProviderInstanceId,
    phase: "pre-update" | "post-update",
  ): Effect.Effect<VerifiedProviderRefresh> =>
    refresh.pipe(
      Effect.flatMap((providers) => {
        const refreshedProviders = providers.filter(
          (candidate) => candidate.driver === provider && candidate.instanceId === instanceId,
        );
        if (refreshedProviders.length === 0) {
          return Effect.succeed<VerifiedProviderRefresh>({
            providers,
            verifiedProviders: [],
            advisoryEnriched: true,
          });
        }
        return Effect.forEach(
          refreshedProviders,
          (refreshedProvider) =>
            enrichProviderSnapshotWithVersionAdvisory(
              refreshedProvider,
              maintenanceCapabilities,
              // Pre/post-update verification must not treat a stale cached version as live proof.
              { fallbackToStale: false },
            ).pipe(
              Effect.provideService(HttpClient.HttpClient, httpClient),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
              Effect.provideService(ProviderVersionCache, versionCache),
            ),
          {
            concurrency: "unbounded",
          },
        ).pipe(
          Effect.map((verifiedProviders): VerifiedProviderRefresh => ({
            providers,
            verifiedProviders,
            advisoryEnriched: true,
          })),
          Effect.catchCause((cause) =>
            Effect.logWarning("Provider version verification failed", {
              provider,
              phase,
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.as<VerifiedProviderRefresh>({
                providers,
                verifiedProviders: refreshedProviders,
                advisoryEnriched: false,
              }),
            ),
          ),
        );
      }),
    );

  const updateProvider: ProviderMaintenanceRunnerShape["updateProvider"] = Effect.fn(
    "ProviderMaintenanceRunner.updateProvider",
  )(function* (target) {
    const provider = typeof target === "string" ? target : target.provider;
    const instanceId =
      typeof target === "string"
        ? defaultInstanceIdForDriver(provider)
        : (target.instanceId ?? defaultInstanceIdForDriver(provider));
    const targetVersion = typeof target === "string" ? undefined : target.targetVersion;
    const capabilities = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
      instanceId,
      provider,
    );
    const lockKey = updateLockKey(capabilities);
    const targetKey = installationTargetKey(provider, capabilities);
    if (lockKey === null || targetKey === null) {
      return yield* new ServerProviderUpdateError({
        provider,
        reason: "This provider does not support one-click updates.",
      });
    }
    // Enabled siblings on the same installation show this update's progress; disabled ones are
    // not refreshed afterwards, so a mirrored state there would never clear.
    const siblingsOnInstallation = (key: string) =>
      siblingInstances(
        instanceId,
        provider,
        (sibling) => installationTargetKey(provider, sibling) === key,
        { enabledOnly: true },
      );
    const stateRecipientsRef = yield* Ref.make(yield* siblingsOnInstallation(targetKey));

    const setUpdateState = (state: ServerProviderUpdateState | null) =>
      Ref.get(stateRecipientsRef).pipe(
        Effect.flatMap((instanceIds) =>
          providerRegistry.setProviderMaintenanceActionState({
            instanceIds,
            action: "update",
            state,
          }),
        ),
      );
    const setQueuedState = setUpdateState(
      makeUpdateState({
        status: "queued",
        startedAt: null,
        finishedAt: null,
        message: "Waiting for another provider update to finish.",
      }),
    ).pipe(Effect.asVoid);

    const runProviderUpdate = Effect.fn("ProviderMaintenanceRunner.runProviderUpdate")(
      function* () {
        const finish = (state: ServerProviderUpdateState) =>
          setUpdateState(state).pipe(Effect.map((providers) => ({ providers })));
        const startedAtRef = yield* Ref.make<string | null>(null);

        const runCommandAndVerify = Effect.fn("ProviderMaintenanceRunner.runCommandAndVerify")(
          function* () {
            const startedAt = yield* nowIso;
            yield* Ref.set(startedAtRef, startedAt);
            const setRunningMessage = (message: string) =>
              setUpdateState(
                makeUpdateState({
                  status: "running",
                  startedAt,
                  finishedAt: null,
                  message,
                }),
              ).pipe(Effect.asVoid);
            yield* setRunningMessage("Checking for the latest version");

            // The cached capabilities chose the lock; re-derive ownership
            // now so the command that runs matches the executable as it is
            // at click time, not as it was at the last health refresh.
            const fresh = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
              instanceId,
              provider,
              { fresh: true },
            );
            if (updateLockKey(fresh) !== lockKey) {
              return yield* finish(
                makeUpdateState({
                  status: "failed",
                  startedAt,
                  finishedAt: yield* nowIso,
                  message: "Provider installation changed. Refresh and try again.",
                }),
              );
            }

            // A fresh resolution can name another executable under the same lock, so the
            // progress follows the installation the command will actually update.
            const freshTargetKey = installationTargetKey(provider, fresh);
            if (freshTargetKey !== null && freshTargetKey !== targetKey) {
              const previous = yield* Ref.get(stateRecipientsRef);
              const next = yield* siblingsOnInstallation(freshTargetKey);
              yield* providerRegistry.setProviderMaintenanceActionState({
                instanceIds: previous.filter((id) => !next.includes(id)),
                action: "update",
                state: null,
              });
              yield* Ref.set(stateRecipientsRef, next);
              yield* setRunningMessage("Checking for the latest version");
            }

            const resolveCandidate = Effect.gen(function* () {
              // Check compatibility against what an unpinned command would install now.
              const shouldInvalidate =
                fresh.lookupLatestVersion !== undefined ||
                fresh.requireVerifiedLatestVersion === true;
              const candidateVersion =
                targetVersion ??
                (yield* (
                  shouldInvalidate
                    ? invalidateLatestProviderVersion(fresh).pipe(
                        Effect.andThen(
                          resolveLatestProviderVersion(fresh, { fallbackToStale: false }),
                        ),
                      )
                    : resolveLatestProviderVersion(fresh, { fallbackToStale: false })
                ).pipe(
                  Effect.provideService(HttpClient.HttpClient, httpClient),
                  Effect.provideService(ProviderVersionCache, versionCache),
                  Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, path),
                ));
              const manifest = yield* manifestService.current;
              const advisory =
                resolveProviderCompatibility(manifest.compatibility, provider, candidateVersion) ??
                resolveProviderCompatibility(
                  ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
                  provider,
                  candidateVersion,
                );
              const unverifiedLatest =
                targetVersion === undefined &&
                fresh.requireVerifiedLatestVersion === true &&
                candidateVersion === null;
              return { candidateVersion, advisory, unverifiedLatest };
            });

            const { advisory, unverifiedLatest } = yield* resolveCandidate;
            const command =
              targetVersion !== undefined
                ? makeTargetedProviderUpdateAction(fresh, targetVersion)
                : fresh.update;
            const managedUpdate = targetVersion === undefined ? fresh.managedUpdate : undefined;
            const rejected =
              targetVersion !== undefined
                ? !command ||
                  advisory?.recommendedVersion !== targetVersion ||
                  advisory.status !== "supported"
                : unverifiedLatest ||
                  advisory?.status === "broken" ||
                  advisory?.status === "unsupported";
            if (rejected || (!command && !managedUpdate)) {
              return yield* finish(
                makeUpdateState({
                  status: "failed",
                  startedAt,
                  finishedAt: yield* nowIso,
                  message:
                    targetVersion !== undefined
                      ? "This version is no longer recommended or this installer cannot install a specific version. Refresh provider settings."
                      : unverifiedLatest
                        ? "Could not verify the latest provider version. Check the network connection and try again."
                        : "The latest provider version is incompatible with this KM Code release. Review provider settings.",
                }),
              );
            }
            if (targetVersion === undefined) {
              const prior = (yield* providerRegistry.getProviders).find(
                (candidate) => candidate.instanceId === instanceId,
              );
              const precheck = yield* verifyFromRefresh(
                providerRegistry.refreshInstance(instanceId),
                provider,
                fresh,
                instanceId,
                "pre-update",
              );
              const alreadyCurrent =
                precheck.advisoryEnriched &&
                prior !== undefined &&
                precheck.verifiedProviders.length > 0 &&
                precheck.verifiedProviders.every(
                  (verified) =>
                    verified.checkedAt !== prior.checkedAt &&
                    verified.installed &&
                    verified.status !== "error" &&
                    verified.versionAdvisory?.status === "current",
                );
              if (alreadyCurrent) {
                return yield* finish(
                  makeUpdateState({
                    status: "succeeded",
                    startedAt,
                    finishedAt: yield* nowIso,
                    message: "Already up to date.",
                  }),
                );
              }
            }

            let preRunFailure: string | null = null;
            const result = yield* command
              ? Effect.gen(function* () {
                  if (targetVersion === undefined && fresh.requireVerifiedLatestVersion === true) {
                    const current =
                      yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
                        instanceId,
                        provider,
                        { fresh: true },
                      );
                    if (
                      updateLockKey(current) !== lockKey ||
                      current.update?.executable !== command.executable
                    ) {
                      preRunFailure = "Provider installation changed. Refresh and try again.";
                      return MANAGED_UPDATE_SUCCEEDED;
                    }
                    yield* setRunningMessage("Checking for the latest version");
                    const rechecked = yield* resolveCandidate;
                    if (rechecked.unverifiedLatest) {
                      preRunFailure =
                        "Could not verify the latest provider version. Check the network connection and try again.";
                      return MANAGED_UPDATE_SUCCEEDED;
                    }
                    if (
                      rechecked.advisory?.status === "broken" ||
                      rechecked.advisory?.status === "unsupported"
                    ) {
                      preRunFailure =
                        "The latest provider version is incompatible with this KM Code release. Review provider settings.";
                      return MANAGED_UPDATE_SUCCEEDED;
                    }
                  }
                  yield* setRunningMessage(`Running ${describeCommand(command)}`);
                  return yield* runMaintenanceCommand(command, setRunningMessage);
                })
              : managedUpdate
                ? // A managed install lands beside the runtime that open sessions hold, so nothing drains.
                  setRunningMessage("Installing the latest version").pipe(
                    Effect.andThen(managedUpdate.run(setRunningMessage)),
                    Effect.as(MANAGED_UPDATE_SUCCEEDED),
                  )
                : Effect.succeed(MANAGED_UPDATE_SUCCEEDED);
            const finishedAt = yield* nowIso;
            if (preRunFailure !== null) {
              return yield* finish(
                makeUpdateState({
                  status: "failed",
                  startedAt,
                  finishedAt,
                  message: preRunFailure,
                }),
              );
            }
            if (result.timedOut || result.exitCode !== 0) {
              return yield* finish(
                makeUpdateState({
                  status: "failed",
                  startedAt,
                  finishedAt,
                  message: failureMessage(result),
                  output: commandOutput(result),
                }),
              );
            }

            yield* setRunningMessage("Verifying the installed version");
            // Homebrew's "latest" moves once the upgrade lands; read it again.
            const verified = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
              instanceId,
              provider,
              { fresh: true },
            );
            const { verifiedProviders } = yield* verifyFromRefresh(
              providerRegistry.refreshInstance(instanceId),
              provider,
              verified,
              instanceId,
              "post-update",
            );
            // "Succeeded" needs the provider to still be installed: an
            // installer that exits 0 and leaves the binary missing is not a
            // success. A missing version alone is not held against it, since
            // Cursor's `about` probe can fail transiently on a healthy binary.
            const couldNotVerify =
              verifiedProviders.length === 0 ||
              verifiedProviders.some(
                (verifiedProvider) =>
                  !isStillInstalled(verifiedProvider) ||
                  (targetVersion !== undefined &&
                    verifiedProvider.version?.replace(/^v/, "") !== targetVersion),
              );
            const stillOutdated =
              targetVersion === undefined &&
              verifiedProviders.some((verifiedProvider) => isOutdatedProvider(verifiedProvider));
            return yield* finish(
              makeUpdateState({
                status: couldNotVerify || stillOutdated ? "unchanged" : "succeeded",
                startedAt,
                finishedAt,
                message: couldNotVerify
                  ? "Update command completed, but KM Code could not verify the provider version."
                  : stillOutdated
                    ? "Update command completed, but KM Code still detects an outdated provider version."
                    : "Provider updated.",
                output: commandOutput(result),
              }),
            );
          },
        );

        const recordFailedUpdate = Effect.fn("ProviderMaintenanceRunner.recordFailedUpdate")(
          function* (cause: Cause.Cause<unknown>) {
            const failure = Cause.squash(cause);
            const startedAt = yield* Ref.get(startedAtRef);
            return yield* finish(
              makeUpdateState({
                status: "failed",
                startedAt,
                finishedAt: yield* nowIso,
                message: failure instanceof Error ? failure.message : "Update command failed.",
                output: null,
              }),
            );
          },
        );

        return yield* runCommandAndVerify().pipe(Effect.catchCause(recordFailedUpdate));
      },
    );

    return yield* commandCoordinator
      .withCommandLock({
        targetKey,
        lockKey,
        onQueued: setQueuedState,
        run: runProviderUpdate(),
      })
      .pipe(
        Effect.mapError((error) =>
          isServerProviderUpdateError(error)
            ? new ServerProviderUpdateError({
                provider,
                reason: error.reason,
              })
            : error,
        ),
      );
  });

  return ProviderMaintenanceRunner.of({
    updateProvider,
  });
});

export const layer = Layer.effect(ProviderMaintenanceRunner, make());
