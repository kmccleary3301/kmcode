// Pi frames are LF-delimited with trailing CR stripped; readline also splits U+2028/U+2029 and corrupts them.
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import {
  MAX_TOOL_OUTPUT_IMAGES,
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
} from "@t3tools/shared/toolOutput";

import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { signalProcessGroup } from "@t3tools/provider-core/server/processGroup";
import { PI_DIALECT, type PiDialect } from "./dialect.ts";

export class PiRpcError extends Schema.TaggedError<PiRpcError>()("PiRpcError", {
  operation: Schema.String,
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Pi RPC ${this.operation} failed${this.detail === undefined ? "" : `: ${this.detail}`}.`;
  }
}

export class PiRpcTimeoutError extends Schema.TaggedError<PiRpcTimeoutError>()(
  "PiRpcTimeoutError",
  {
    operation: Schema.String,
    timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
  },
) {
  override get message(): string {
    return `Pi RPC ${this.operation} failed: timed out after ${this.timeoutMs}ms.`;
  }
}

export type PiRpcRecord = Record<string, unknown>;

export function piRecordField(input: unknown, key: string): unknown {
  return Predicate.isObject(input) ? input[key] : undefined;
}

export function piRecordString(input: unknown, key: string): string | undefined {
  const value = piRecordField(input, key);
  return Predicate.isString(value) ? value : undefined;
}

export function piRecordNumber(input: unknown, key: string): number | undefined {
  const value = piRecordField(input, key);
  return Predicate.isNumber(value) && Number.isFinite(value) ? value : undefined;
}

// Pi provider names and model ids may both contain "/", so a slug only splits
// reliably through the `{provider, id}` pairs `get_available_models` reported.
export function findReportedPiModel(
  slug: string,
  reportedModels: unknown,
): { provider: string; modelId: string } | undefined {
  if (!Array.isArray(reportedModels)) return undefined;
  for (const model of reportedModels) {
    const provider = piRecordString(model, "provider");
    const modelId = piRecordString(model, "id");
    if (provider !== undefined && modelId !== undefined && `${provider}/${modelId}` === slug)
      return { provider, modelId };
  }
  return undefined;
}

export function resolvePiModelSlug(
  slug: string,
  reportedModels: unknown,
): { provider: string; modelId: string } | null {
  const reported = findReportedPiModel(slug, reportedModels);
  if (reported !== undefined) return reported;
  const separator = slug.indexOf("/");
  if (separator <= 0 || separator === slug.length - 1) return null;
  return { provider: slug.slice(0, separator), modelId: slug.slice(separator + 1) };
}

export interface PiRpcSpawnOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string | undefined;
  readonly env: NodeJS.ProcessEnv;
  readonly dialect?: PiDialect;
  /** Puts the running Pi in its agent scope, where the platform can only do that after spawn. */
  readonly hold?: ((pid: number) => Effect.Effect<void>) | undefined;
}

export interface PiRpcConnection {
  readonly send: (record: PiRpcRecord) => Effect.Effect<void, PiRpcError>;
  readonly request: (
    record: PiRpcRecord,
    timeoutMs?: number,
  ) => Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>;
  readonly events: Queue.Queue<PiRpcRecord, PiRpcError>;
  readonly exited: Effect.Effect<number, PiRpcError>;
  readonly terminate: Effect.Effect<void>;
  readonly getAvailableCommands: () => PiRpcRecord | undefined;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const TERMINATION_GRACE = Duration.seconds(1);
const TERMINATION_POLL_INTERVAL = Duration.millis(20);

interface PendingPiRequest {
  readonly deferred: Deferred.Deferred<unknown, PiRpcError>;
}

// MCP duplicates images in model content and CallToolResult; budget both plus bounded overhead.
const MAX_PI_RECORD_CHARS =
  2 * MAX_TOOL_OUTPUT_IMAGES * MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH + 8 * 1024 * 1024;

function makeJsonlFramer() {
  let buffer = "";
  let dropping = false;
  return (chunk: string) => {
    const lines: string[] = [];
    const droppedLengths: number[] = [];
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf("\n", start);
      const end = newline < 0 ? chunk.length : newline;
      if (!dropping) {
        if (buffer.length + end - start > MAX_PI_RECORD_CHARS) {
          droppedLengths.push(buffer.length + end - start);
          buffer = "";
          dropping = true;
        } else {
          buffer += chunk.slice(start, end);
        }
      }
      if (newline < 0) break;
      if (!dropping && buffer.length > 0) {
        lines.push(buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer);
      }
      buffer = "";
      dropping = false;
      start = newline + 1;
    }
    return { lines, droppedLengths };
  };
}

// Report the observed length before LF arrives; an unterminated response can time out first.
const logDroppedPiRecords = (droppedLengths: ReadonlyArray<number>) =>
  Effect.forEach(
    droppedLengths,
    (recordLength) =>
      Effect.logWarning("Dropping oversized pi stdout record.", {
        recordLength,
        maxRecordLength: MAX_PI_RECORD_CHARS,
      }),
    { discard: true },
  );

const UnknownFromJsonString = Schema.fromJsonString(Schema.Unknown);
const decodeJsonLine = Schema.decodeSync(UnknownFromJsonString);
const encodeJsonLine = Schema.encodeSync(UnknownFromJsonString);

const OMP_CHUNK_PAYLOAD_BYTES = 256 * 1024;
const OMP_MAX_REASSEMBLED_BYTES = 64 * 1024 * 1024;

interface PendingOmpChunks {
  readonly chunkId: string;
  readonly count: number;
  readonly byteLength: number;
  readonly chunks: Array<Uint8Array>;
  nextIndex: number;
  receivedBytes: number;
}

function piRpcRecord(value: unknown): PiRpcRecord | undefined {
  return Predicate.isObject(value) && !Array.isArray(value) ? value : undefined;
}

class OmpChunkAssembler {
  private pending: PendingOmpChunks | undefined;

  accept(record: PiRpcRecord): PiRpcRecord | undefined {
    if (record["type"] !== "rpc_chunk") {
      if (this.pending !== undefined) {
        this.pending = undefined;
        throw new Error("OMP rpc_chunk sequence was interrupted");
      }
      return record;
    }
    const chunkId = piRecordString(record, "chunkId");
    const index = piRecordNumber(record, "index");
    const count = piRecordNumber(record, "count");
    const byteLength = piRecordNumber(record, "byteLength");
    const data = piRecordString(record, "data");
    if (
      chunkId === undefined ||
      chunkId.length === 0 ||
      chunkId.length > 128 ||
      index === undefined ||
      !Number.isSafeInteger(index) ||
      count === undefined ||
      !Number.isSafeInteger(count) ||
      count < 2 ||
      count > OMP_MAX_REASSEMBLED_BYTES / OMP_CHUNK_PAYLOAD_BYTES ||
      byteLength === undefined ||
      !Number.isSafeInteger(byteLength) ||
      byteLength < 1 ||
      byteLength > OMP_MAX_REASSEMBLED_BYTES ||
      index < 0 ||
      index >= count ||
      data === undefined ||
      data.length === 0 ||
      data.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)
    ) {
      this.pending = undefined;
      throw new Error("Invalid OMP rpc_chunk metadata");
    }
    const chunk = Buffer.from(data, "base64");
    if (chunk.byteLength === 0 || chunk.byteLength > OMP_CHUNK_PAYLOAD_BYTES) {
      this.pending = undefined;
      throw new Error("OMP rpc_chunk payload exceeds the transport limit");
    }
    if (this.pending === undefined) {
      if (index !== 0) throw new Error("OMP rpc_chunk sequence must start at index 0");
      this.pending = { chunkId, count, byteLength, chunks: [], nextIndex: 0, receivedBytes: 0 };
    }
    const pending = this.pending;
    if (
      pending.chunkId !== chunkId ||
      pending.count !== count ||
      pending.byteLength !== byteLength ||
      pending.nextIndex !== index
    ) {
      this.pending = undefined;
      throw new Error("OMP rpc_chunk sequence mismatch");
    }
    pending.receivedBytes += chunk.byteLength;
    if (pending.receivedBytes > pending.byteLength) {
      this.pending = undefined;
      throw new Error("OMP rpc_chunk sequence exceeds declared length");
    }
    pending.chunks.push(chunk);
    pending.nextIndex += 1;
    if (pending.nextIndex < pending.count) return undefined;
    this.pending = undefined;
    if (pending.receivedBytes !== pending.byteLength) {
      throw new Error("OMP rpc_chunk sequence length mismatch");
    }
    const bytes = Buffer.concat(pending.chunks, pending.receivedBytes);
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const result = piRpcRecord(parsed);
    if (result === undefined || typeof result["type"] !== "string") {
      throw new Error("Reassembled OMP RPC frame is not a record");
    }
    return result;
  }
}

const PI_ERROR_DETAIL_MAX_CHARS = 200;

function summarizePiError(error: unknown): string {
  const text = typeof error === "string" ? error : JSON.stringify(error);
  if (text === undefined) return "unknown error";
  return text.length > PI_ERROR_DETAIL_MAX_CHARS
    ? `${text.slice(0, PI_ERROR_DETAIL_MAX_CHARS)}…`
    : text;
}

const PI_STDERR_TAIL_BYTES = 16 * 1024;

class PiStderrTail {
  private readonly bytes = new Uint8Array(PI_STDERR_TAIL_BYTES);
  private start = 0;
  private length = 0;

  append(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    if (chunk.byteLength >= PI_STDERR_TAIL_BYTES) {
      this.bytes.set(chunk.subarray(chunk.byteLength - PI_STDERR_TAIL_BYTES));
      this.start = 0;
      this.length = PI_STDERR_TAIL_BYTES;
      return;
    }

    const overflow = Math.max(0, this.length + chunk.byteLength - PI_STDERR_TAIL_BYTES);
    this.start = (this.start + overflow) % PI_STDERR_TAIL_BYTES;
    this.length -= overflow;
    const writeAt = (this.start + this.length) % PI_STDERR_TAIL_BYTES;
    const firstLength = Math.min(chunk.byteLength, PI_STDERR_TAIL_BYTES - writeAt);
    this.bytes.set(chunk.subarray(0, firstLength), writeAt);
    this.bytes.set(chunk.subarray(firstLength), 0);
    this.length += chunk.byteLength;
  }

  toString(): string {
    const tail = new Uint8Array(this.length);
    const firstLength = Math.min(this.length, PI_STDERR_TAIL_BYTES - this.start);
    tail.set(this.bytes.subarray(this.start, this.start + firstLength));
    tail.set(this.bytes.subarray(0, this.length - firstLength), firstLength);
    return new TextDecoder().decode(tail);
  }
}

// Pi 0.84+ may exit 1 during import without any protocol output.
function makePiCrashSignature(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/u).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return undefined;
  return makeProviderFailure({ message: lines.slice(-5).join(" | ") }).message;
}

function describePiStdoutClosure(exitCode: number | undefined, crashSignature?: string): string {
  if (exitCode === undefined || !Number.isFinite(exitCode)) {
    return "pi process closed stdout";
  }
  const exitDetail = `pi process exited with code ${exitCode}`;
  return crashSignature === undefined ? exitDetail : `${exitDetail}: ${crashSignature}`;
}

function parsePiRecord(line: string): PiRpcRecord | undefined {
  try {
    const parsed: unknown = decodeJsonLine(line);
    return Predicate.isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `hasExited` is consulted before each signal. Once the original child is
 * gone its pid/pgid can be recycled by the OS, so escalating blindly could
 * deliver SIGKILL to an unrelated process.
 */
const terminatePiProcess = Effect.fn("PiRpc.terminatePiProcess")(function* (
  kill: (signal: NodeJS.Signals) => boolean,
  hasExited: () => boolean,
  groupGone: () => boolean,
) {
  if (hasExited()) return;
  if (!kill("SIGTERM")) return;
  yield* Effect.sleep(TERMINATION_POLL_INTERVAL).pipe(
    Effect.repeat({ until: groupGone }),
    Effect.timeoutOption(TERMINATION_GRACE),
  );
  if (hasExited()) return;
  kill("SIGKILL");
});

export const makePiRpcConnection = Effect.fnUntraced(function* (options: PiRpcSpawnOptions) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const scope = yield* Effect.scope;
  const dialect = options.dialect ?? PI_DIALECT;

  const spawnCommand = yield* resolveSpawnCommand(options.command, [...options.args], {
    env: options.env,
  }).pipe(Effect.mapError((cause) => new PiRpcError({ operation: "spawn", cause })));
  const child = yield* spawner
    .spawn(
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        env: options.env,
        extendEnv: false,
        shell: spawnCommand.shell,
        detached: platform !== "win32",
        // On stdin EOF Pi quits without its SIGTERM handler, so the later SIGTERM kills it mid-cleanup.
        stdin: { stream: "pipe", endOnDone: false },
      }),
    )
    .pipe(Effect.mapError((cause) => new PiRpcError({ operation: "spawn", cause })));

  let childExited = false;
  let diagnosingStdoutClose = false;

  const killProcessGroup = (signal: NodeJS.Signals): boolean => {
    try {
      if (platform === "win32") {
        process.kill(Number(child.pid), signal);
      } else {
        signalProcessGroup(Number(child.pid), signal);
      }
      return true;
    } catch {
      return false;
    }
  };

  const hasExited = (): boolean => {
    if (childExited) return true;
    try {
      if (platform === "win32") process.kill(Number(child.pid), 0);
      else signalProcessGroup(Number(child.pid), 0);
      return false;
    } catch {
      return true;
    }
  };

  // EPERM means a group member is still alive, so only ESRCH ends the SIGTERM grace early.
  const processGroupGone = (): boolean => {
    try {
      signalProcessGroup(Number(child.pid), 0);
      return false;
    } catch (cause) {
      return (cause as NodeJS.ErrnoException | undefined)?.code === "ESRCH";
    }
  };

  // Windows process.kill leaves extension children and pipes alive; taskkill /T reaps the tree.
  const terminateWindowsTree = Effect.gen(function* () {
    if (hasExited()) return;
    const taskkill = yield* spawner.spawn(
      ChildProcess.make(windowsSystem32Path(yield* HostProcess.Environment, "taskkill.exe"), [
        "/PID",
        String(child.pid),
        "/T",
        "/F",
      ]),
    );
    yield* taskkill.exitCode;
  }).pipe(Effect.scoped, Effect.ignore);

  const terminateProcess =
    platform === "win32"
      ? terminateWindowsTree
      : terminatePiProcess(killProcessGroup, hasExited, processGroupGone);

  // Register teardown immediately after spawn so interrupted setup cannot leak a detached process.
  yield* Scope.addFinalizer(scope, terminateProcess.pipe(Effect.ignore, Effect.uninterruptible));
  if (options.hold !== undefined) yield* options.hold(Number(child.pid));

  const pendingRequests = new Map<string, PendingPiRequest>();
  const events = yield* Queue.unbounded<PiRpcRecord, PiRpcError>();
  const outgoing = yield* Queue.unbounded<Uint8Array, PiRpcError>();
  const transportDown = yield* Deferred.make<never, PiRpcError>();
  const exitDeferred = yield* Deferred.make<number, PiRpcError>();
  const stderrTail = new PiStderrTail();
  const stderrDone = yield* Deferred.make<void>();
  const isOmp = dialect.binary === "omp";
  const readyDeferred = isOmp ? yield* Deferred.make<PiRpcRecord, PiRpcError>() : undefined;
  const chunkAssembler = isOmp ? new OmpChunkAssembler() : undefined;
  let lastAvailableCommands: PiRpcRecord | undefined;
  let nextRequestId = 0;

  const failTransport = Effect.fn("PiRpc.failTransport")(function* (error: PiRpcError) {
    const claimed = yield* Deferred.fail(transportDown, error);
    if (!claimed) return;
    if (readyDeferred !== undefined) yield* Deferred.fail(readyDeferred, error);
    for (const [key, pending] of pendingRequests) {
      pendingRequests.delete(key);
      yield* Deferred.fail(pending.deferred, error);
    }
    yield* Queue.fail(outgoing, error);
    yield* Queue.fail(events, error);
  });

  const routeRecord =
    /* Protocol records and writes include streaming deltas; avoid a span per record. */
    Effect.fnUntraced(function* (record: PiRpcRecord) {
      if (record["type"] === "ready" && readyDeferred !== undefined) {
        yield* Deferred.succeed(readyDeferred, record);
      }
      if (record["type"] === "available_commands_update") {
        lastAvailableCommands = record;
      }
      if (record["type"] === "response" && typeof record["id"] === "string") {
        const pending = pendingRequests.get(record["id"]);
        if (pending !== undefined) {
          pendingRequests.delete(record["id"]);
          if (record["success"] === true) {
            yield* Deferred.succeed(pending.deferred, record["data"]);
          } else {
            yield* Deferred.fail(
              pending.deferred,
              new PiRpcError({
                operation: String(record["command"] ?? "request"),
                detail: summarizePiError(record["error"]),
                ...(record["error"] === undefined ? {} : { cause: record["error"] }),
              }),
            );
          }
          return;
        }
      }
      yield* Queue.offer(events, record);
    });

  const routeFrame = Effect.fnUntraced(function* (record: PiRpcRecord) {
    if (chunkAssembler === undefined) {
      yield* routeRecord(record);
      return;
    }
    const result = yield* Effect.result(
      Effect.try({
        try: () => chunkAssembler.accept(record),
        catch: (cause) =>
          new PiRpcError({
            operation: "reassemble",
            detail: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      }),
    );
    if (Result.isFailure(result)) {
      yield* failTransport(result.failure);
      return;
    }
    if (result.success !== undefined) yield* routeRecord(result.success);
  });

  // Watch exit before reading stdout so immediate crashes populate exitDeferred for diagnosis.
  yield* child.exitCode.pipe(
    Effect.matchEffect({
      onFailure: (cause) =>
        Deferred.fail(exitDeferred, new PiRpcError({ operation: "exit", cause })),
      onSuccess: (code) =>
        Effect.suspend(() => {
          childExited = true;
          return Deferred.succeed(exitDeferred, Number(code));
        }),
    }),
    Effect.forkIn(scope),
  );

  yield* Effect.gen(function* () {
    const frame = makeJsonlFramer();
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          const { lines, droppedLengths } = frame(chunk);
          yield* logDroppedPiRecords(droppedLengths);
          for (const line of lines) {
            const record = parsePiRecord(line);
            if (record === undefined) {
              yield* Effect.logDebug("Dropping non-JSON pi stdout line.", {
                lineLength: line.length,
              });
              continue;
            }
            yield* routeFrame(record);
          }
        }),
      ),
    );
    const flushed = frame("\n");
    yield* logDroppedPiRecords(flushed.droppedLengths);
    for (const line of flushed.lines) {
      const trailing = parsePiRecord(line);
      if (trailing !== undefined) yield* routeFrame(trailing);
    }
  }).pipe(
    Effect.matchCauseEffect({
      onFailure: (cause) => failTransport(new PiRpcError({ operation: "read", cause })),
      // The enclosing operation owns the span for this inline handler.
      onSuccess: Effect.fnUntraced(function* () {
        // Claim stdout-close diagnosis before waiting so broken stdin cannot replace the exit error.
        diagnosingStdoutClose = true;
        const polled = yield* Deferred.poll(exitDeferred);
        const maybeExitCode = Option.isSome(polled)
          ? yield* polled.value.pipe(
              Effect.asSome,
              Effect.orElseSucceed(() => Option.none<number>()),
            )
          : yield* Deferred.await(exitDeferred).pipe(
              Effect.timeoutOption(Duration.millis(250)),
              // Stdout-close waits need wall time; TestClock would strand Stop-with-restart without an exit.
              Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
              Effect.orElseSucceed(() => Option.none<number>()),
            );
        let crashSignature: string | undefined;
        if (isOmp && Option.isSome(maybeExitCode) && maybeExitCode.value !== 0) {
          yield* Deferred.await(stderrDone).pipe(
            Effect.timeoutOption(Duration.millis(250)),
            Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
            Effect.ignore,
          );
          crashSignature = makePiCrashSignature(stderrTail.toString());
        }
        return yield* failTransport(
          new PiRpcError({
            operation: "read",
            detail: describePiStdoutClosure(
              Option.isSome(maybeExitCode) ? maybeExitCode.value : undefined,
              crashSignature,
            ),
          }),
        );
      }),
    }),
    Effect.forkIn(scope),
  );

  yield* child.stderr.pipe(
    Stream.tap((chunk) => Effect.sync(() => stderrTail.append(chunk))),
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      chunk.trim().length === 0
        ? Effect.void
        : // Log stderr length only; unbounded text may contain credentials or prompts.
          Effect.logDebug("pi stderr", { stderrLength: chunk.length }),
    ),
    Effect.ensuring(Deferred.succeed(stderrDone, undefined).pipe(Effect.asVoid)),
    Effect.ignore,
    Effect.forkIn(scope),
  );

  // Start the reader first so stdout-close diagnosis can win over broken-pipe stdin.
  yield* Stream.fromQueue(outgoing).pipe(
    Stream.run(child.stdin),
    Effect.catchCause((cause) =>
      diagnosingStdoutClose
        ? Effect.void
        : failTransport(new PiRpcError({ operation: "write", cause })),
    ),
    Effect.forkIn(scope),
  );

  const send =
    /* Protocol records and writes include streaming deltas; avoid a span per record. */
    Effect.fnUntraced(function* (record: PiRpcRecord): Effect.fn.Return<void, PiRpcError> {
      const accepted = yield* Queue.offer(
        outgoing,
        new TextEncoder().encode(`${encodeJsonLine(record)}\n`),
      );
      if (!accepted) {
        return yield* Deferred.await(transportDown);
      }
    });

  const request = Effect.fn("PiRpc.request")(function* (
    record: PiRpcRecord,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  ): Effect.fn.Return<unknown, PiRpcError | PiRpcTimeoutError> {
    const id = `t3-${nextRequestId++}`;
    const deferred = yield* Deferred.make<unknown, PiRpcError>();
    pendingRequests.set(id, { deferred });
    yield* send({ ...record, id }).pipe(
      Effect.tapError(() => Effect.sync(() => pendingRequests.delete(id))),
    );
    return yield* Effect.raceFirst(Deferred.await(deferred), Deferred.await(transportDown)).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs),
        orElse: () =>
          Effect.fail(
            new PiRpcTimeoutError({
              operation: String(record["type"] ?? "request"),
              timeoutMs,
            }),
          ),
      }),
      Effect.onInterrupt(() => Effect.sync(() => pendingRequests.delete(id))),
      Effect.onError(() => Effect.sync(() => pendingRequests.delete(id))),
    );
  });
  if (readyDeferred !== undefined) {
    const readyRecord = yield* Effect.raceFirst(
      Deferred.await(readyDeferred),
      Deferred.await(transportDown),
    ).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(DEFAULT_REQUEST_TIMEOUT_MS),
        orElse: () =>
          Effect.fail(
            new PiRpcError({
              operation: "ready",
              detail: `timed out after ${DEFAULT_REQUEST_TIMEOUT_MS}ms`,
            }),
          ),
      }),
    );
    const supported = readyRecord["supportedProtocolVersions"];
    if (!Array.isArray(supported) || !supported.includes(2)) {
      const error = new PiRpcError({
        operation: "negotiate_protocol",
        detail: "OMP did not advertise protocol version 2",
      });
      yield* failTransport(error);
      return yield* error;
    }
    yield* request({ type: "negotiate_protocol", protocolVersion: 2 }).pipe(
      Effect.mapError((error) =>
        error._tag === "PiRpcError"
          ? error
          : new PiRpcError({
              operation: "negotiate_protocol",
              detail: `timed out after ${error.timeoutMs}ms`,
            }),
      ),
    );
  }

  return {
    send,
    request,
    events,
    exited: Deferred.await(exitDeferred),
    terminate: failTransport(
      new PiRpcError({ operation: "terminate", detail: "pi process was stopped" }),
    ).pipe(Effect.andThen(terminateProcess), Effect.ignore, Effect.uninterruptible),
    getAvailableCommands: () => lastAvailableCommands,
  } satisfies PiRpcConnection;
});
