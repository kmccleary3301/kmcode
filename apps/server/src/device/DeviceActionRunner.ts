import {
  type DeviceError,
  DeviceHostId,
  DeviceId,
  DeviceOperationError,
  type DevicePlatform,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const DEFAULT_ACTION_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const FORCE_KILL_AFTER = "1 second";
const RELEASE_AFTER_CANCEL = "3 seconds";
const MAX_EVIDENCE_TEXT_CHARS = 64_000;

export const MOBILE_ACTION_NAMES = [
  "openApp",
  "snapshot",
  "tap",
  "type",
  "press",
  "key",
  "scroll",
  "swipe",
  "back",
  "home",
  "alert",
  "deepLink",
  "wait",
] as const;

export const MobileActionName = Schema.Literals(MOBILE_ACTION_NAMES);
export type MobileActionName = typeof MobileActionName.Type;

export const MobileActionOutcome = Schema.Literals(["delivered", "partial", "refused", "unknown"]);
export type MobileActionOutcome = typeof MobileActionOutcome.Type;

export const MobileRefusalReason = Schema.Literals([
  "cancelled",
  "control_generation_mismatch",
  "stale_observation_revision",
  "stale_ref",
  "sensitive_egress_locked",
  "invalid_arguments",
  "unsupported_key",
  "agent_device_refused",
]);
export type MobileRefusalReason = typeof MobileRefusalReason.Type;

export const MobileTargetIdentity = Schema.Struct({
  surface: Schema.Literal("mobile"),
  hostId: DeviceHostId,
  deviceId: DeviceId,
  controlGeneration: Schema.Int,
  observationRevision: Schema.Int,
  session: Schema.optional(Schema.String),
  refsGeneration: Schema.optional(Schema.Int),
});
export type MobileTargetIdentity = typeof MobileTargetIdentity.Type;

export const MobileAgentDeviceStatus = Schema.Struct({
  command: Schema.String,
  exitCode: Schema.NullOr(Schema.Int),
  signal: Schema.optional(Schema.String),
  timedOut: Schema.optional(Schema.Boolean),
  cancelled: Schema.optional(Schema.Boolean),
  dispatched: Schema.optional(Schema.Literals(["yes", "no", "unknown"])),
  errorCode: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  hint: Schema.optional(Schema.String),
});
export type MobileAgentDeviceStatus = typeof MobileAgentDeviceStatus.Type;

export const MobileActionEvidence = Schema.Struct({
  rawJson: Schema.optional(Schema.Unknown),
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
  snapshot: Schema.optional(Schema.Unknown),
  durationMs: Schema.Number,
  completedAt: Schema.String,
});
export type MobileActionEvidence = typeof MobileActionEvidence.Type;

export const MobileActionResult = Schema.Struct({
  outcome: MobileActionOutcome,
  action: MobileActionName,
  target: MobileTargetIdentity,
  refusalReason: Schema.optional(MobileRefusalReason),
  message: Schema.optional(Schema.String),
  agentDeviceStatus: Schema.optional(MobileAgentDeviceStatus),
  evidenceSuppressed: Schema.optional(Schema.Boolean),
  suppressionReason: Schema.optional(Schema.String),
  evidence: Schema.optional(MobileActionEvidence),
});
export type MobileActionResult = typeof MobileActionResult.Type;

export const MobileScrollDirection = Schema.Literals([
  "up",
  "down",
  "left",
  "right",
  "top",
  "bottom",
  "refresh",
]);
export type MobileScrollDirection = typeof MobileScrollDirection.Type;

export const MobileSwipePattern = Schema.Literals(["one-way", "ping-pong"]);
export type MobileSwipePattern = typeof MobileSwipePattern.Type;

export const MobileBackMode = Schema.Literals(["in-app", "system"]);
export type MobileBackMode = typeof MobileBackMode.Type;

export const MobileAlertAction = Schema.Literals(["get", "accept", "dismiss", "wait"]);
export type MobileAlertAction = typeof MobileAlertAction.Type;

export const MobileKeyName = Schema.Literals([
  "enter",
  "return",
  "dismiss",
  "back",
  "home",
  "keyboard_status",
]);
export type MobileKeyName = typeof MobileKeyName.Type;

export type MobileAgentAction =
  | {
      readonly type: "openApp";
      readonly app: string;
      readonly url?: string | undefined;
      readonly relaunch?: boolean | undefined;
      readonly noSnapshot?: boolean | undefined;
      readonly activity?: string | undefined;
      readonly metroHost?: string | undefined;
      readonly metroPort?: number | undefined;
      readonly bundleUrl?: string | undefined;
      readonly launchUrl?: string | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "snapshot";
      readonly interactiveOnly?: boolean | undefined;
      readonly diff?: boolean | undefined;
      readonly depth?: number | undefined;
      readonly scope?: string | undefined;
      readonly raw?: boolean | undefined;
      readonly actions?: boolean | undefined;
      readonly observeOnly?: boolean | undefined;
      readonly forceFull?: boolean | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "tap";
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
      readonly x?: number | undefined;
      readonly y?: number | undefined;
      readonly count?: number | undefined;
      readonly doubleTap?: boolean | undefined;
      readonly holdMs?: number | undefined;
      readonly intervalMs?: number | undefined;
      readonly settle?: boolean | undefined;
      readonly settleQuietMs?: number | undefined;
      readonly verify?: boolean | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "type";
      readonly text: string;
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
      readonly x?: number | undefined;
      readonly y?: number | undefined;
      readonly clear?: boolean | undefined;
      readonly delayMs?: number | undefined;
      readonly settle?: boolean | undefined;
      readonly settleQuietMs?: number | undefined;
      readonly verify?: boolean | undefined;
      readonly sensitive?: boolean | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "press";
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
      readonly x?: number | undefined;
      readonly y?: number | undefined;
      readonly key?: string | undefined;
      readonly count?: number | undefined;
      readonly doubleTap?: boolean | undefined;
      readonly holdMs?: number | undefined;
      readonly intervalMs?: number | undefined;
      readonly settle?: boolean | undefined;
      readonly settleQuietMs?: number | undefined;
      readonly verify?: boolean | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "key";
      readonly key: string;
    }
  | {
      readonly type: "scroll";
      readonly direction: MobileScrollDirection;
      readonly amount?: number | undefined;
      readonly pixels?: number | undefined;
      readonly durationMs?: number | undefined;
      readonly until?: string | undefined;
      readonly maxPasses?: number | undefined;
      readonly settle?: boolean | undefined;
      readonly settleQuietMs?: number | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "swipe";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly count?: number | undefined;
      readonly pauseMs?: number | undefined;
      readonly pattern?: MobileSwipePattern | undefined;
      readonly settle?: boolean | undefined;
      readonly settleQuietMs?: number | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "back";
      readonly mode?: MobileBackMode | undefined;
      readonly settle?: boolean | undefined;
      readonly settleQuietMs?: number | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "home";
    }
  | {
      readonly type: "alert";
      readonly alertAction: MobileAlertAction;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "deepLink";
      readonly url: string;
      readonly app?: string | undefined;
      readonly noSnapshot?: boolean | undefined;
      readonly timeoutMs?: number | undefined;
    }
  | {
      readonly type: "wait";
      readonly durationMs?: number | undefined;
      readonly text?: string | undefined;
      readonly ref?: string | undefined;
      readonly selector?: string | undefined;
      readonly absentSelector?: string | undefined;
      readonly stable?: boolean | undefined;
      readonly quietMs?: number | undefined;
      readonly timeoutMs?: number | undefined;
    };

/** Flat MCP input schema for `device_snapshot` so every provider accepts the JSON Schema. */
export const DeviceToolSnapshotInput = Schema.Struct({
  deviceId: Schema.optional(
    DeviceId.annotate({
      description: "Device id. Default: the last device opened in this thread.",
    }),
  ),
  hostId: Schema.optional(DeviceHostId),
  controlGeneration: Schema.optional(
    Schema.Int.annotate({
      description: "Expected control generation; mismatched calls are refused.",
    }),
  ),
  interactiveOnly: Schema.optional(
    Schema.Boolean.annotate({ description: "Filter to interactive elements (-i). Default true." }),
  ),
  diff: Schema.optional(Schema.Boolean),
  depth: Schema.optional(Schema.Int),
  scope: Schema.optional(Schema.String),
  raw: Schema.optional(Schema.Boolean),
  actions: Schema.optional(Schema.Boolean),
  observeOnly: Schema.optional(Schema.Boolean),
  forceFull: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(Schema.Int),
});
export type DeviceToolSnapshotInput = typeof DeviceToolSnapshotInput.Type;

/** Flat MCP input schema for `device_act` covering every typed mobile action. */
export const DeviceToolActInput = Schema.Struct({
  action: MobileActionName,
  deviceId: Schema.optional(
    DeviceId.annotate({
      description: "Device id. Default: the last device opened in this thread.",
    }),
  ),
  hostId: Schema.optional(DeviceHostId),
  controlGeneration: Schema.optional(
    Schema.Int.annotate({
      description: "Expected control generation; mismatched calls are refused.",
    }),
  ),
  observationRevision: Schema.optional(
    Schema.Int.annotate({
      description: "Expected observation revision from the last snapshot; stale refs are refused.",
    }),
  ),
  app: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  relaunch: Schema.optional(Schema.Boolean),
  noSnapshot: Schema.optional(Schema.Boolean),
  activity: Schema.optional(Schema.String),
  metroHost: Schema.optional(Schema.String),
  metroPort: Schema.optional(Schema.Int),
  bundleUrl: Schema.optional(Schema.String),
  launchUrl: Schema.optional(Schema.String),
  interactiveOnly: Schema.optional(Schema.Boolean),
  diff: Schema.optional(Schema.Boolean),
  depth: Schema.optional(Schema.Int),
  scope: Schema.optional(Schema.String),
  raw: Schema.optional(Schema.Boolean),
  actions: Schema.optional(Schema.Boolean),
  observeOnly: Schema.optional(Schema.Boolean),
  forceFull: Schema.optional(Schema.Boolean),
  ref: Schema.optional(Schema.String),
  selector: Schema.optional(Schema.String),
  x: Schema.optional(Schema.Finite),
  y: Schema.optional(Schema.Finite),
  x1: Schema.optional(Schema.Finite),
  y1: Schema.optional(Schema.Finite),
  x2: Schema.optional(Schema.Finite),
  y2: Schema.optional(Schema.Finite),
  text: Schema.optional(Schema.String),
  clear: Schema.optional(Schema.Boolean),
  sensitive: Schema.optional(Schema.Boolean),
  key: Schema.optional(Schema.String),
  direction: Schema.optional(MobileScrollDirection),
  amount: Schema.optional(Schema.Finite),
  pixels: Schema.optional(Schema.Finite),
  durationMs: Schema.optional(Schema.Int),
  until: Schema.optional(Schema.String),
  maxPasses: Schema.optional(Schema.Int),
  count: Schema.optional(Schema.Int),
  doubleTap: Schema.optional(Schema.Boolean),
  holdMs: Schema.optional(Schema.Int),
  intervalMs: Schema.optional(Schema.Int),
  delayMs: Schema.optional(Schema.Int),
  pauseMs: Schema.optional(Schema.Int),
  pattern: Schema.optional(MobileSwipePattern),
  backMode: Schema.optional(MobileBackMode),
  alertAction: Schema.optional(MobileAlertAction),
  absentSelector: Schema.optional(Schema.String),
  stable: Schema.optional(Schema.Boolean),
  quietMs: Schema.optional(Schema.Int),
  settle: Schema.optional(Schema.Boolean),
  settleQuietMs: Schema.optional(Schema.Int),
  verify: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(Schema.Int),
});
export type DeviceToolActInput = typeof DeviceToolActInput.Type;

export interface MobileTargetState {
  readonly hostId: DeviceHostId;
  readonly deviceId: DeviceId;
  readonly controlGeneration: number;
  readonly observationRevision: number;
  readonly refsGeneration?: number | undefined;
  readonly sensitiveLocked: boolean;
}

export interface MobileSensitiveLockGuard {
  readonly lockId: string;
  readonly release: Effect.Effect<void>;
}

export interface ResolvedAgentDeviceTarget {
  readonly hostId: DeviceHostId;
  readonly deviceId: DeviceId;
  readonly platform: DevicePlatform;
  readonly session: string;
  readonly targetArgs: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
}

export interface AgentDeviceCommandInvocation {
  readonly hostId: DeviceHostId;
  readonly deviceId: DeviceId;
  readonly platform: DevicePlatform;
  readonly session: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string | undefined;
  readonly cwd?: string | undefined;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
}

export interface AgentDeviceCommandExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly signal?: string | undefined;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

export interface AgentDeviceCommandExecutor {
  readonly execute: (
    invocation: AgentDeviceCommandInvocation,
  ) => Effect.Effect<AgentDeviceCommandExecResult, DeviceError>;
}

export interface MobileDeviceActionExecutionRequest {
  readonly hostId: DeviceHostId;
  readonly deviceId: DeviceId;
  readonly action: MobileAgentAction;
  readonly resolveTarget: Effect.Effect<ResolvedAgentDeviceTarget, DeviceError>;
  readonly expectedControlGeneration?: number | undefined;
  readonly expectedObservationRevision?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface DeviceActionRunner {
  readonly execute: (
    request: MobileDeviceActionExecutionRequest,
  ) => Effect.Effect<MobileActionResult, DeviceError>;
  readonly targetState: (input: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
  }) => Effect.Effect<MobileTargetState>;
  readonly bumpControlGeneration: (input: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
  }) => Effect.Effect<number>;
  readonly enterSensitiveInterval: (input: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
    readonly reason?: string | undefined;
  }) => Effect.Effect<MobileSensitiveLockGuard>;
  readonly withSensitiveLock: <A, E, R>(
    input: {
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
      readonly reason?: string | undefined;
    },
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly isSensitiveLocked: (input: {
    readonly hostId: DeviceHostId;
    readonly deviceId: DeviceId;
  }) => Effect.Effect<boolean>;
}

interface DeviceRuntimeState {
  controlGeneration: number;
  observationRevision: number;
  refsGeneration: number | undefined;
  readonly queue: Semaphore.Semaphore;
  readonly sensitiveLocks: Map<
    string,
    { readonly reason?: string | undefined; readonly enteredAt: number }
  >;
}

interface BuiltCommandOk {
  readonly ok: true;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string | undefined;
  readonly isObservation: boolean;
  readonly producesObservation: boolean;
  readonly selfSensitive: boolean;
}

interface BuiltCommandRefused {
  readonly ok: false;
  readonly refusalReason: MobileRefusalReason;
  readonly message: string;
}

type BuiltCommand = BuiltCommandOk | BuiltCommandRefused;

const KEY_TO_COMMAND: Readonly<Record<string, ReadonlyArray<string>>> = {
  enter: ["keyboard", "enter"],
  return: ["keyboard", "enter"],
  dismiss: ["keyboard", "dismiss"],
  escape: ["keyboard", "dismiss"],
  hidekeyboard: ["keyboard", "dismiss"],
  back: ["back"],
  home: ["home"],
  keyboard_status: ["keyboard", "status"],
};

const PRE_DISPATCH_ERROR_CODES = new Set([
  "INVALID_ARGS",
  "DEVICE_NOT_FOUND",
  "DEVICE_IN_USE",
  "TOOL_MISSING",
  "APP_NOT_INSTALLED",
  "UNSUPPORTED_PLATFORM",
  "UNSUPPORTED_OPERATION",
  "NOT_IMPLEMENTED",
  "SESSION_NOT_FOUND",
  "UNAUTHORIZED",
  "AMBIGUOUS_MATCH",
  "REPLAY_DIVERGENCE",
  "REPAIR_SESSION_EXPIRED",
  "ALERT_BUTTON_NOT_FOUND",
  "ELEMENT_NOT_FOUND",
  "STALE_REF",
  "RUNNER_BUSY",
]);

const STALE_REF_CODES = new Set(["STALE_REF", "REFS_STALE", "ELEMENT_NOT_FOUND"]);

const UNKNOWN_REASON_PATTERNS = new Set([
  "runner_main_thread_timeout",
  "back_swipe_unverified",
  "keyboard_return_unavailable",
]);

const PRE_DISPATCH_STDERR_MARKERS = [
  "SESSION_NOT_FOUND",
  "DEVICE_IN_USE",
  "INVALID_ARGS",
  "Call device_open first",
  "ECONNREFUSED",
  "EPERM",
  "EACCES",
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const truncateText = (text: string): string =>
  text.length <= MAX_EVIDENCE_TEXT_CHARS
    ? text
    : `${text.slice(0, MAX_EVIDENCE_TEXT_CHARS)}\n...<truncated>`;

const parseAgentDeviceJson = (stdout: string): Record<string, unknown> | undefined => {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    // Some commands emit log lines before a final JSON line.
    const lines = trimmed.split(/\r?\n/u);
    for (let index = lines.length - 1; index >= 0; index--) {
      const candidate = lines[index]?.trim();
      if (!candidate || !candidate.startsWith("{")) continue;
      try {
        const parsed: unknown = JSON.parse(candidate);
        if (isRecord(parsed)) return parsed;
      } catch {
        // continue scanning
      }
    }
    return undefined;
  }
};

const extractRefsGeneration = (data: unknown): number | undefined => {
  if (!isRecord(data)) return undefined;
  const candidate = data.refsGeneration;
  return typeof candidate === "number" && Number.isInteger(candidate) ? candidate : undefined;
};

const extractSnapshotPayload = (action: MobileActionName, data: unknown): unknown => {
  if (!isRecord(data)) return undefined;
  if (action === "snapshot") return data;
  if (data.snapshot !== undefined) return data.snapshot;
  if (data.diff !== undefined) return data.diff;
  if (data.nodes !== undefined || data.tree !== undefined) return data;
  return undefined;
};

const resolveUiTargetPositionals = (target: {
  readonly ref?: string | undefined;
  readonly selector?: string | undefined;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
}): { readonly ok: true; readonly positionals: ReadonlyArray<string> } | BuiltCommandRefused => {
  const hasRef = target.ref !== undefined && target.ref.trim().length > 0;
  const hasSelector = target.selector !== undefined && target.selector.trim().length > 0;
  const hasCoords = target.x !== undefined || target.y !== undefined;
  const modes = Number(hasRef) + Number(hasSelector) + Number(hasCoords);
  if (modes === 0) {
    return {
      ok: false,
      refusalReason: "invalid_arguments",
      message: "Provide one target: ref, selector, or both x and y coordinates.",
    };
  }
  if (modes > 1) {
    return {
      ok: false,
      refusalReason: "invalid_arguments",
      message: "Provide only one target mode: ref, selector, or x/y coordinates.",
    };
  }
  if (hasCoords) {
    if (target.x === undefined || target.y === undefined) {
      return {
        ok: false,
        refusalReason: "invalid_arguments",
        message: "Both x and y coordinates are required when targeting by coordinates.",
      };
    }
    return { ok: true, positionals: [String(target.x), String(target.y)] };
  }
  return { ok: true, positionals: [hasRef ? target.ref!.trim() : target.selector!.trim()] };
};

const settleFlags = (
  input: {
    readonly settle?: boolean | undefined;
    readonly settleQuietMs?: number | undefined;
    readonly verify?: boolean | undefined;
    readonly timeoutMs?: number | undefined;
  },
  sensitiveLocked: boolean,
): ReadonlyArray<string> => [
  ...(input.verify && !sensitiveLocked ? ["--verify"] : []),
  ...(input.settle && !sensitiveLocked ? ["--settle"] : []),
  ...(input.settle && !sensitiveLocked && input.settleQuietMs !== undefined
    ? ["--settle-quiet", String(input.settleQuietMs)]
    : []),
  ...(input.timeoutMs !== undefined ? ["--timeout", String(input.timeoutMs)] : []),
];

/** Pure translation from typed `MobileAgentAction` to `agent-device` CLI invocation args. */
export const buildAgentDeviceCommandArgs = (
  action: MobileAgentAction,
  targetArgs: ReadonlyArray<string>,
  options: { readonly sensitiveLocked: boolean },
): BuiltCommand => {
  const { sensitiveLocked } = options;

  switch (action.type) {
    case "openApp": {
      const app = action.app.trim();
      if (!app) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "openApp requires a non-empty app bundle id, package id, or name.",
        };
      }
      const suppressSnapshot = action.noSnapshot === true || sensitiveLocked;
      const args: Array<string> = [
        "open",
        app,
        ...(action.url ? [action.url] : []),
        ...(action.relaunch ? ["--relaunch"] : []),
        ...(suppressSnapshot ? ["--no-snapshot"] : []),
        ...(action.activity ? ["--activity", action.activity] : []),
        ...(action.metroHost ? ["--metro-host", action.metroHost] : []),
        ...(action.metroPort !== undefined ? ["--metro-port", String(action.metroPort)] : []),
        ...(action.bundleUrl ? ["--bundle-url", action.bundleUrl] : []),
        ...(action.launchUrl ? ["--launch-url", action.launchUrl] : []),
        ...(action.timeoutMs !== undefined ? ["--timeout", String(action.timeoutMs)] : []),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: "open",
        args,
        isObservation: false,
        producesObservation: !suppressSnapshot,
        selfSensitive: false,
      };
    }

    case "deepLink": {
      const url = action.url.trim();
      if (!url) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "deepLink requires a non-empty url.",
        };
      }
      const suppressSnapshot = action.noSnapshot === true || sensitiveLocked;
      const args: Array<string> = [
        "open",
        ...(action.app?.trim() ? [action.app.trim(), url] : [url]),
        ...(suppressSnapshot ? ["--no-snapshot"] : []),
        ...(action.timeoutMs !== undefined ? ["--timeout", String(action.timeoutMs)] : []),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: "open",
        args,
        isObservation: false,
        producesObservation: !suppressSnapshot,
        selfSensitive: false,
      };
    }

    case "snapshot": {
      const args: Array<string> = [
        "snapshot",
        ...(action.interactiveOnly !== false ? ["-i"] : []),
        ...(action.diff ? ["--diff"] : []),
        ...(action.depth !== undefined ? ["--depth", String(action.depth)] : []),
        ...(action.scope ? ["--scope", action.scope] : []),
        ...(action.raw ? ["--raw"] : []),
        ...(action.actions ? ["--actions"] : []),
        ...(action.observeOnly ? ["--observe-only"] : []),
        ...(action.forceFull ? ["--force-full"] : []),
        ...(action.timeoutMs !== undefined ? ["--timeout", String(action.timeoutMs)] : []),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: "snapshot",
        args,
        isObservation: true,
        producesObservation: true,
        selfSensitive: false,
      };
    }

    case "tap": {
      const resolved = resolveUiTargetPositionals(action);
      if (!resolved.ok) return resolved;
      const args: Array<string> = [
        "press",
        ...resolved.positionals,
        ...(action.count !== undefined ? ["--count", String(action.count)] : []),
        ...(action.doubleTap ? ["--double-tap"] : []),
        ...(action.holdMs !== undefined ? ["--hold-ms", String(action.holdMs)] : []),
        ...(action.intervalMs !== undefined ? ["--interval-ms", String(action.intervalMs)] : []),
        ...settleFlags(action, sensitiveLocked),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: "press",
        args,
        isObservation: false,
        producesObservation: action.settle === true && !sensitiveLocked,
        selfSensitive: false,
      };
    }

    case "press": {
      if (action.key !== undefined && action.key.trim().length > 0) {
        const mapped = KEY_TO_COMMAND[action.key.trim().toLowerCase()];
        if (!mapped) {
          return {
            ok: false,
            refusalReason: "unsupported_key",
            message: `Unsupported mobile key '${action.key}'. Supported keys: enter, return, dismiss, back, home, keyboard_status.`,
          };
        }
        const isObservation = mapped[0] === "keyboard" && mapped[1] === "status";
        return {
          ok: true,
          command: mapped.join(" "),
          args: [...mapped, ...targetArgs, "--json"],
          isObservation,
          producesObservation: false,
          selfSensitive: false,
        };
      }
      const resolved = resolveUiTargetPositionals(action);
      if (!resolved.ok) return resolved;
      const args: Array<string> = [
        "press",
        ...resolved.positionals,
        ...(action.count !== undefined ? ["--count", String(action.count)] : []),
        ...(action.doubleTap ? ["--double-tap"] : []),
        ...(action.holdMs !== undefined ? ["--hold-ms", String(action.holdMs)] : []),
        ...(action.intervalMs !== undefined ? ["--interval-ms", String(action.intervalMs)] : []),
        ...settleFlags(action, sensitiveLocked),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: "press",
        args,
        isObservation: false,
        producesObservation: action.settle === true && !sensitiveLocked,
        selfSensitive: false,
      };
    }

    case "key": {
      const mapped = KEY_TO_COMMAND[action.key.trim().toLowerCase()];
      if (!mapped) {
        return {
          ok: false,
          refusalReason: "unsupported_key",
          message: `Unsupported mobile key '${action.key}'. Supported keys: enter, return, dismiss, back, home, keyboard_status.`,
        };
      }
      const isObservation = mapped[0] === "keyboard" && mapped[1] === "status";
      return {
        ok: true,
        command: mapped.join(" "),
        args: [...mapped, ...targetArgs, "--json"],
        isObservation,
        producesObservation: false,
        selfSensitive: false,
      };
    }

    case "type": {
      const selfSensitive = action.sensitive === true;
      const effectiveSensitive = sensitiveLocked || selfSensitive;
      const hasTarget =
        action.ref !== undefined ||
        action.selector !== undefined ||
        action.x !== undefined ||
        action.y !== undefined;
      if (hasTarget) {
        const resolved = resolveUiTargetPositionals(action);
        if (!resolved.ok) return resolved;
        const useStdin = effectiveSensitive && action.text.length > 0;
        const flags: Array<string> = [
          ...(action.delayMs !== undefined ? ["--delay-ms", String(action.delayMs)] : []),
          ...(useStdin ? ["--text-stdin"] : []),
          ...settleFlags(action, effectiveSensitive),
          ...targetArgs,
          "--json",
        ];
        const args: Array<string> = useStdin
          ? ["fill", ...resolved.positionals, ...flags]
          : action.text.startsWith("-")
            ? ["fill", ...resolved.positionals, ...flags, "--", action.text]
            : ["fill", ...resolved.positionals, action.text, ...flags];
        return {
          ok: true,
          command: "fill",
          args,
          ...(useStdin ? { stdin: action.text } : {}),
          isObservation: false,
          producesObservation: action.settle === true && !effectiveSensitive,
          selfSensitive,
        };
      }
      // `agent-device type` appends to the currently focused input and never accepts --settle.
      const flags: Array<string> = [
        ...(action.delayMs !== undefined ? ["--delay-ms", String(action.delayMs)] : []),
        ...targetArgs,
        "--json",
      ];
      const args: Array<string> = action.text.startsWith("-")
        ? ["type", ...flags, "--", action.text]
        : ["type", action.text, ...flags];
      return {
        ok: true,
        command: "type",
        args,
        isObservation: false,
        producesObservation: false,
        selfSensitive,
      };
    }

    case "scroll": {
      const args: Array<string> = [
        "scroll",
        action.direction,
        ...(action.amount !== undefined ? [String(action.amount)] : []),
        ...(action.pixels !== undefined ? ["--pixels", String(action.pixels)] : []),
        ...(action.durationMs !== undefined ? ["--duration-ms", String(action.durationMs)] : []),
        ...(action.until ? ["--until", action.until] : []),
        ...(action.maxPasses !== undefined ? ["--max-passes", String(action.maxPasses)] : []),
        ...settleFlags(action, sensitiveLocked),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: "scroll",
        args,
        isObservation: false,
        producesObservation: action.settle === true && !sensitiveLocked,
        selfSensitive: false,
      };
    }

    case "swipe": {
      const args: Array<string> = [
        "swipe",
        String(action.x1),
        String(action.y1),
        String(action.x2),
        String(action.y2),
        ...(action.count !== undefined ? ["--count", String(action.count)] : []),
        ...(action.pauseMs !== undefined ? ["--pause-ms", String(action.pauseMs)] : []),
        ...(action.pattern ? ["--pattern", action.pattern] : []),
        ...settleFlags(action, sensitiveLocked),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: "swipe",
        args,
        isObservation: false,
        producesObservation: action.settle === true && !sensitiveLocked,
        selfSensitive: false,
      };
    }

    case "back": {
      const args: Array<string> = [
        "back",
        ...(action.mode === "in-app" ? ["--in-app"] : action.mode === "system" ? ["--system"] : []),
        ...settleFlags(action, sensitiveLocked),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: "back",
        args,
        isObservation: false,
        producesObservation: action.settle === true && !sensitiveLocked,
        selfSensitive: false,
      };
    }

    case "home":
      return {
        ok: true,
        command: "home",
        args: ["home", ...targetArgs, "--json"],
        isObservation: false,
        producesObservation: false,
        selfSensitive: false,
      };

    case "alert": {
      const isObservation = action.alertAction === "get";
      const args: Array<string> = [
        "alert",
        action.alertAction,
        ...(action.timeoutMs !== undefined &&
        (action.alertAction === "wait" || action.alertAction === "get")
          ? [String(action.timeoutMs)]
          : []),
        ...targetArgs,
        "--json",
      ];
      return {
        ok: true,
        command: `alert ${action.alertAction}`,
        args,
        isObservation,
        producesObservation: false,
        selfSensitive: false,
      };
    }

    case "wait": {
      const conditions = [
        action.durationMs !== undefined,
        action.text !== undefined,
        action.ref !== undefined,
        action.selector !== undefined,
        action.absentSelector !== undefined,
        action.stable === true,
      ].filter(Boolean).length;
      if (conditions !== 1) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message:
            "wait requires exactly one condition: durationMs, text, ref, selector, absentSelector, or stable=true.",
        };
      }
      const positionals: Array<string> =
        action.durationMs !== undefined
          ? [String(action.durationMs)]
          : action.text !== undefined
            ? [
                "text",
                action.text,
                ...(action.timeoutMs !== undefined ? [String(action.timeoutMs)] : []),
              ]
            : action.ref !== undefined
              ? [action.ref, ...(action.timeoutMs !== undefined ? [String(action.timeoutMs)] : [])]
              : action.selector !== undefined
                ? [
                    action.selector,
                    ...(action.timeoutMs !== undefined ? [String(action.timeoutMs)] : []),
                  ]
                : action.absentSelector !== undefined
                  ? [
                      "absent",
                      action.absentSelector,
                      ...(action.timeoutMs !== undefined ? [String(action.timeoutMs)] : []),
                    ]
                  : [
                      "stable",
                      ...(action.quietMs !== undefined ? [String(action.quietMs)] : []),
                      ...(action.timeoutMs !== undefined ? [String(action.timeoutMs)] : []),
                    ];
      return {
        ok: true,
        command: "wait",
        args: ["wait", ...positionals, ...targetArgs, "--json"],
        isObservation: false,
        producesObservation: false,
        selfSensitive: false,
      };
    }
  }
};

/** Decodes flat MCP `device_act` arguments into a typed `MobileAgentAction` or returns a refusal. */
export const decodeMobileAgentAction = (
  input: DeviceToolActInput,
): { readonly ok: true; readonly action: MobileAgentAction } | BuiltCommandRefused => {
  switch (input.action) {
    case "openApp":
      if (!input.app?.trim()) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "openApp requires `app` (bundle id, package id, or app name).",
        };
      }
      return {
        ok: true,
        action: {
          type: "openApp",
          app: input.app,
          url: input.url,
          relaunch: input.relaunch,
          noSnapshot: input.noSnapshot,
          activity: input.activity,
          metroHost: input.metroHost,
          metroPort: input.metroPort,
          bundleUrl: input.bundleUrl,
          launchUrl: input.launchUrl,
          timeoutMs: input.timeoutMs,
        },
      };
    case "deepLink":
      if (!input.url?.trim()) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "deepLink requires `url`.",
        };
      }
      return {
        ok: true,
        action: {
          type: "deepLink",
          url: input.url,
          app: input.app,
          noSnapshot: input.noSnapshot,
          timeoutMs: input.timeoutMs,
        },
      };
    case "snapshot":
      return {
        ok: true,
        action: {
          type: "snapshot",
          interactiveOnly: input.interactiveOnly,
          diff: input.diff,
          depth: input.depth,
          scope: input.scope,
          raw: input.raw,
          actions: input.actions,
          observeOnly: input.observeOnly,
          forceFull: input.forceFull,
          timeoutMs: input.timeoutMs,
        },
      };
    case "tap":
      return {
        ok: true,
        action: {
          type: "tap",
          ref: input.ref,
          selector: input.selector,
          x: input.x,
          y: input.y,
          count: input.count,
          doubleTap: input.doubleTap,
          holdMs: input.holdMs,
          intervalMs: input.intervalMs,
          settle: input.settle,
          settleQuietMs: input.settleQuietMs,
          verify: input.verify,
          timeoutMs: input.timeoutMs,
        },
      };
    case "type":
      if (input.text === undefined) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "type requires `text`.",
        };
      }
      return {
        ok: true,
        action: {
          type: "type",
          text: input.text,
          ref: input.ref,
          selector: input.selector,
          x: input.x,
          y: input.y,
          clear: input.clear,
          delayMs: input.delayMs,
          settle: input.settle,
          settleQuietMs: input.settleQuietMs,
          verify: input.verify,
          sensitive: input.sensitive,
          timeoutMs: input.timeoutMs,
        },
      };
    case "press":
      return {
        ok: true,
        action: {
          type: "press",
          ref: input.ref,
          selector: input.selector,
          x: input.x,
          y: input.y,
          key: input.key,
          count: input.count,
          doubleTap: input.doubleTap,
          holdMs: input.holdMs,
          intervalMs: input.intervalMs,
          settle: input.settle,
          settleQuietMs: input.settleQuietMs,
          verify: input.verify,
          timeoutMs: input.timeoutMs,
        },
      };
    case "key":
      if (!input.key?.trim()) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "key requires `key` (enter, return, dismiss, back, home, keyboard_status).",
        };
      }
      return {
        ok: true,
        action: { type: "key", key: input.key },
      };
    case "scroll":
      if (!input.direction) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "scroll requires `direction` (up, down, left, right, top, bottom, refresh).",
        };
      }
      return {
        ok: true,
        action: {
          type: "scroll",
          direction: input.direction,
          amount: input.amount,
          pixels: input.pixels,
          durationMs: input.durationMs,
          until: input.until,
          maxPasses: input.maxPasses,
          settle: input.settle,
          settleQuietMs: input.settleQuietMs,
          timeoutMs: input.timeoutMs,
        },
      };
    case "swipe":
      if (
        input.x1 === undefined ||
        input.y1 === undefined ||
        input.x2 === undefined ||
        input.y2 === undefined
      ) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "swipe requires `x1`, `y1`, `x2`, and `y2` coordinates.",
        };
      }
      return {
        ok: true,
        action: {
          type: "swipe",
          x1: input.x1,
          y1: input.y1,
          x2: input.x2,
          y2: input.y2,
          count: input.count,
          pauseMs: input.pauseMs,
          pattern: input.pattern,
          settle: input.settle,
          settleQuietMs: input.settleQuietMs,
          timeoutMs: input.timeoutMs,
        },
      };
    case "back":
      return {
        ok: true,
        action: {
          type: "back",
          mode: input.backMode,
          settle: input.settle,
          settleQuietMs: input.settleQuietMs,
          timeoutMs: input.timeoutMs,
        },
      };
    case "home":
      return { ok: true, action: { type: "home" } };
    case "alert":
      if (!input.alertAction) {
        return {
          ok: false,
          refusalReason: "invalid_arguments",
          message: "alert requires `alertAction` (accept, dismiss, get, or wait).",
        };
      }
      return {
        ok: true,
        action: {
          type: "alert",
          alertAction: input.alertAction,
          timeoutMs: input.timeoutMs,
        },
      };
    case "wait":
      return {
        ok: true,
        action: {
          type: "wait",
          durationMs: input.durationMs,
          text: input.text,
          ref: input.ref,
          selector: input.selector,
          absentSelector: input.absentSelector,
          stable: input.stable,
          quietMs: input.quietMs,
          timeoutMs: input.timeoutMs,
        },
      };
  }
};

interface ClassifiedExecOutcome {
  readonly outcome: MobileActionOutcome;
  readonly refusalReason?: MobileRefusalReason | undefined;
  readonly message?: string | undefined;
  readonly agentDeviceStatus: MobileAgentDeviceStatus;
  readonly parsedJson?: Record<string, unknown> | undefined;
  readonly snapshot?: unknown;
  readonly refsGeneration?: number | undefined;
}

/** Classifies a completed/aborted `agent-device` command into the Stage 1 4-state contract. */
export const classifyAgentDeviceResult = (
  command: string,
  action: MobileActionName,
  execResult: AgentDeviceCommandExecResult,
): ClassifiedExecOutcome => {
  if (execResult.cancelled) {
    return {
      outcome: "unknown",
      message:
        "Mobile action was cancelled after dispatch to agent-device; device state is unknown (no rollback is claimed and no automatic retry was performed).",
      agentDeviceStatus: {
        command,
        exitCode: execResult.exitCode,
        ...(execResult.signal !== undefined ? { signal: execResult.signal } : {}),
        cancelled: true,
        dispatched: "unknown",
        reason: "cancelled_in_flight",
      },
    };
  }

  if (execResult.timedOut) {
    return {
      outcome: "unknown",
      message: "Mobile action timed out after dispatch to agent-device; device state is unknown.",
      agentDeviceStatus: {
        command,
        exitCode: execResult.exitCode,
        ...(execResult.signal !== undefined ? { signal: execResult.signal } : {}),
        timedOut: true,
        dispatched: "unknown",
        reason: "timed_out_in_flight",
      },
    };
  }

  if (execResult.exitCode === null && execResult.signal !== undefined) {
    return {
      outcome: "unknown",
      message: `agent-device terminated by signal ${execResult.signal}; device state is unknown.`,
      agentDeviceStatus: {
        command,
        exitCode: null,
        signal: execResult.signal,
        dispatched: "unknown",
        reason: "terminated_by_signal",
      },
    };
  }

  const parsed = parseAgentDeviceJson(execResult.stdout);
  const envelopeOk =
    parsed !== undefined
      ? parsed.success !== undefined
        ? parsed.success === true
        : parsed.ok !== undefined
          ? parsed.ok === true
          : execResult.exitCode === 0
      : execResult.exitCode === 0;

  if (execResult.exitCode === 0 && envelopeOk) {
    const data = parsed?.data ?? parsed;
    const dataRecord = isRecord(data) ? data : undefined;
    const isPartial =
      dataRecord !== undefined &&
      (dataRecord.partial === true ||
        dataRecord.status === "partial" ||
        dataRecord.initialSnapshotError !== undefined ||
        dataRecord.launchConfirmation === "unanswered" ||
        (typeof dataRecord.dispatchedSteps === "number" &&
          dataRecord.refPlanPending !== undefined));
    const snapshot = extractSnapshotPayload(action, data);
    const refsGeneration = extractRefsGeneration(data);
    return {
      outcome: isPartial ? "partial" : "delivered",
      ...(isPartial && typeof dataRecord?.initialSnapshotError === "string"
        ? { message: `Action completed partially: ${dataRecord.initialSnapshotError}` }
        : {}),
      agentDeviceStatus: {
        command,
        exitCode: 0,
        dispatched: "yes",
        ...(typeof dataRecord?.status === "string" ? { reason: dataRecord.status } : {}),
      },
      ...(parsed !== undefined ? { parsedJson: parsed } : {}),
      ...(snapshot !== undefined ? { snapshot } : {}),
      ...(refsGeneration !== undefined ? { refsGeneration } : {}),
    };
  }

  const errorObj = isRecord(parsed?.error) ? parsed.error : undefined;
  const details = isRecord(errorObj?.details) ? errorObj.details : undefined;
  const errorCode = typeof errorObj?.code === "string" ? errorObj.code : undefined;
  const reason = typeof details?.reason === "string" ? details.reason : undefined;
  const message =
    typeof errorObj?.message === "string"
      ? errorObj.message
      : execResult.stderr.trim() ||
        execResult.stdout.trim() ||
        `agent-device exited with code ${execResult.exitCode}`;
  const hint = typeof errorObj?.hint === "string" ? errorObj.hint : undefined;
  const dispatched =
    details?.dispatched === "yes" ||
    details?.dispatched === "no" ||
    details?.dispatched === "unknown"
      ? details.dispatched
      : undefined;
  const dispatchedSteps =
    typeof details?.dispatchedSteps === "number"
      ? details.dispatchedSteps
      : typeof details?.executed === "number"
        ? details.executed
        : undefined;

  const baseStatus: MobileAgentDeviceStatus = {
    command,
    exitCode: execResult.exitCode,
    ...(execResult.signal !== undefined ? { signal: execResult.signal } : {}),
    ...(dispatched !== undefined ? { dispatched } : {}),
    ...(errorCode !== undefined ? { errorCode } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(message ? { message } : {}),
    ...(hint !== undefined ? { hint } : {}),
  };

  if (
    (dispatchedSteps !== undefined && dispatchedSteps > 0) ||
    details?.partial === true ||
    reason === "text_entry_focus_not_observed"
  ) {
    return {
      outcome: "partial",
      message,
      agentDeviceStatus: baseStatus,
      ...(parsed !== undefined ? { parsedJson: parsed } : {}),
    };
  }

  if (
    dispatched === "unknown" ||
    (reason !== undefined && UNKNOWN_REASON_PATTERNS.has(reason)) ||
    errorCode === "UNKNOWN"
  ) {
    return {
      outcome: "unknown",
      message,
      agentDeviceStatus: baseStatus,
      ...(parsed !== undefined ? { parsedJson: parsed } : {}),
    };
  }

  const isStaleRef =
    (errorCode !== undefined && STALE_REF_CODES.has(errorCode)) ||
    (reason !== undefined && /stale[_-]?ref|refs?[_-]?generation/iu.test(reason)) ||
    /stale ref/iu.test(message);

  if (isStaleRef && dispatched !== "yes") {
    return {
      outcome: "refused",
      refusalReason: "stale_ref",
      message,
      agentDeviceStatus: { ...baseStatus, dispatched: dispatched ?? "no" },
      ...(parsed !== undefined ? { parsedJson: parsed } : {}),
    };
  }

  const combinedText = `${execResult.stderr}\n${execResult.stdout}`;
  const isPreDispatchRefusal =
    dispatched === "no" ||
    (dispatched === undefined &&
      ((errorCode !== undefined && PRE_DISPATCH_ERROR_CODES.has(errorCode)) ||
        PRE_DISPATCH_STDERR_MARKERS.some((marker) => combinedText.includes(marker))));

  if (isPreDispatchRefusal) {
    return {
      outcome: "refused",
      refusalReason: "agent_device_refused",
      message,
      agentDeviceStatus: { ...baseStatus, dispatched: dispatched ?? "no" },
      ...(parsed !== undefined ? { parsedJson: parsed } : {}),
    };
  }

  return {
    outcome: "unknown",
    message,
    agentDeviceStatus: { ...baseStatus, dispatched: dispatched ?? "unknown" },
    ...(parsed !== undefined ? { parsedJson: parsed } : {}),
  };
};

const awaitAbortSignal = (signal: AbortSignal): Effect.Effect<void> =>
  signal.aborted
    ? Effect.void
    : Effect.callback<void>((resume) => {
        const onAbort = () => resume(Effect.void);
        signal.addEventListener("abort", onAbort, { once: true });
        return Effect.sync(() => {
          signal.removeEventListener("abort", onAbort);
        });
      });

const collectStreamText = (
  stream: Stream.Stream<Uint8Array, unknown>,
  maxBytes: number,
): Effect.Effect<string> =>
  stream.pipe(
    Stream.runFold(
      () => ({ chunks: [] as Array<Uint8Array>, bytes: 0 }),
      (state, chunk) => {
        if (state.bytes >= maxBytes) return state;
        const remaining = maxBytes - state.bytes;
        const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
        state.chunks.push(slice);
        return { chunks: state.chunks, bytes: state.bytes + slice.byteLength };
      },
    ),
    Effect.map(({ chunks, bytes }) => Buffer.concat(chunks, bytes).toString("utf8")),
    Effect.orElseSucceed(() => ""),
  );

const sanitizedAgentDeviceEnv = (baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    ELECTRON_RUN_AS_NODE: "1",
    FORCE_COLOR: "0",
    NO_COLOR: "1",
    AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1",
  };
  delete env.AGENT_DEVICE_DAEMON_BASE_URL;
  delete env.AGENT_DEVICE_DAEMON_AUTH_TOKEN;
  delete env.AGENT_DEVICE_CONFIG;
  return env;
};

/**
 * Production in-server executor that spawns the pinned `agent-device` CLI inside
 * KMCode's server process (bypassing any agent shell network sandbox) and cleanly
 * terminates the child process on `AbortSignal` or timeout.
 */
export const makeChildProcessAgentDeviceExecutor = (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly resolveRuntime: Effect.Effect<
    { readonly nodePath: string; readonly entryPath: string },
    DeviceError
  >;
  readonly baseEnv?: NodeJS.ProcessEnv | undefined;
  readonly maxOutputBytes?: number | undefined;
  readonly onStdoutChunk?: ((chunk: Uint8Array) => void) | undefined;
}): AgentDeviceCommandExecutor => {
  const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  return {
    execute: Effect.fn("DeviceActionRunner.executeChildProcess")(function* (invocation) {
      const { nodePath, entryPath } = yield* input.resolveRuntime;
      const env = sanitizedAgentDeviceEnv(input.baseEnv ?? process.env);

      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const childScope = yield* Scope.make();
          const child = yield* input.spawner
            .spawn(
              ChildProcess.make(nodePath, [entryPath, ...invocation.args], {
                ...(invocation.cwd !== undefined ? { cwd: invocation.cwd } : {}),
                env,
                extendEnv: false,
                stdin: invocation.stdin !== undefined ? "pipe" : "ignore",
                stdout: "pipe",
                stderr: "pipe",
                forceKillAfter: FORCE_KILL_AFTER,
              }),
            )
            .pipe(
              Scope.provide(childScope),
              Effect.mapError(
                (cause) =>
                  new DeviceOperationError({
                    operation: invocation.command,
                    reason: "command_failed",
                    cause,
                  }),
              ),
              Effect.tapError(() => Scope.close(childScope, Exit.void).pipe(Effect.ignore)),
            );

          let cancelled = false;
          let timedOut = false;

          const writeStdin =
            invocation.stdin === undefined
              ? Effect.void
              : Stream.run(Stream.encodeText(Stream.make(invocation.stdin)), child.stdin).pipe(
                  Effect.ignore,
                );

          const stdoutStream =
            input.onStdoutChunk === undefined
              ? child.stdout
              : child.stdout.pipe(
                  Stream.tap((chunk) => Effect.sync(() => input.onStdoutChunk?.(chunk))),
                );

          const runToCompletion = Effect.all(
            [
              collectStreamText(stdoutStream, maxOutputBytes),
              collectStreamText(child.stderr, maxOutputBytes),
              child.exitStatus.pipe(Effect.option),
              writeStdin,
            ],
            { concurrency: "unbounded" },
          );

          const terminateChild = Effect.gen(function* () {
            yield* child
              .kill({ killSignal: "SIGTERM", forceKillAfter: FORCE_KILL_AFTER })
              .pipe(Effect.ignore);
            const closeFiber = yield* Scope.close(childScope, Exit.void).pipe(Effect.forkDetach);
            yield* Fiber.await(closeFiber).pipe(Effect.timeoutOption(RELEASE_AFTER_CANCEL));
          });

          const abortWatcher =
            invocation.signal === undefined
              ? Effect.never
              : awaitAbortSignal(invocation.signal).pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      cancelled = true;
                    }),
                  ),
                  Effect.andThen(terminateChild),
                );

          const timeoutWatcher = Effect.sleep(Duration.millis(invocation.timeoutMs)).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                timedOut = true;
              }),
            ),
            Effect.andThen(terminateChild),
          );

          const raceExit = yield* restore(
            Effect.raceFirst(
              runToCompletion.pipe(
                Effect.map((completed) => ({ _tag: "completed" as const, completed })),
              ),
              Effect.raceFirst(abortWatcher, timeoutWatcher).pipe(
                Effect.as({ _tag: "stopped" as const }),
              ),
            ),
          ).pipe(Effect.exit);

          if (Exit.isFailure(raceExit)) {
            yield* terminateChild;
            return yield* Effect.failCause(raceExit.cause);
          }

          if (raceExit.value._tag === "stopped") {
            return {
              stdout: "",
              stderr: "",
              exitCode: null,
              signal: "SIGTERM",
              timedOut,
              cancelled,
            } satisfies AgentDeviceCommandExecResult;
          }

          yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore);
          const [stdout, stderr, status] = raceExit.value.completed;
          if (cancelled || invocation.signal?.aborted) {
            return {
              stdout: "",
              stderr: "",
              exitCode:
                Option.isSome(status) && status.value._tag === "Exited"
                  ? Number(status.value.code)
                  : null,
              signal:
                Option.isSome(status) && status.value._tag === "Signaled"
                  ? status.value.signal
                  : "SIGTERM",
              timedOut: false,
              cancelled: true,
            } satisfies AgentDeviceCommandExecResult;
          }
          if (timedOut) {
            return {
              stdout: "",
              stderr: "",
              exitCode: null,
              signal: "SIGTERM",
              timedOut: true,
              cancelled: false,
            } satisfies AgentDeviceCommandExecResult;
          }
          if (Option.isSome(status)) {
            if (status.value._tag === "Exited") {
              return {
                stdout,
                stderr,
                exitCode: Number(status.value.code),
                timedOut: false,
                cancelled: false,
              } satisfies AgentDeviceCommandExecResult;
            }
            return {
              stdout,
              stderr,
              exitCode: null,
              signal: status.value.signal,
              timedOut: false,
              cancelled: false,
            } satisfies AgentDeviceCommandExecResult;
          }
          return {
            stdout,
            stderr,
            exitCode: null,
            timedOut: false,
            cancelled: false,
          } satisfies AgentDeviceCommandExecResult;
        }),
      );
    }),
  };
};

/**
 * In-server typed mobile runner enforcing scoped target identity, 4-state outcomes,
 * abortable queuing vs post-dispatch `unknown`, sensitive egress lock, and raw evidence.
 */
export const makeDeviceActionRunner = (
  executor: AgentDeviceCommandExecutor,
): DeviceActionRunner => {
  const devices = new Map<string, DeviceRuntimeState>();
  let nextLockOrdinal = 0;

  const deviceKey = (hostId: DeviceHostId, deviceId: DeviceId) =>
    JSON.stringify([hostId, deviceId]);

  const getOrCreate = (hostId: DeviceHostId, deviceId: DeviceId): DeviceRuntimeState => {
    const key = deviceKey(hostId, deviceId);
    let state = devices.get(key);
    if (!state) {
      state = {
        controlGeneration: 1,
        observationRevision: 0,
        refsGeneration: undefined,
        queue: Semaphore.makeUnsafe(1),
        sensitiveLocks: new Map(),
      };
      devices.set(key, state);
    }
    return state;
  };

  const identityOf = (
    hostId: DeviceHostId,
    deviceId: DeviceId,
    state: DeviceRuntimeState,
    session?: string,
  ): MobileTargetIdentity => ({
    surface: "mobile",
    hostId,
    deviceId,
    controlGeneration: state.controlGeneration,
    observationRevision: state.observationRevision,
    ...(session !== undefined ? { session } : {}),
    ...(state.refsGeneration !== undefined ? { refsGeneration: state.refsGeneration } : {}),
  });

  const makeRefused = (
    hostId: DeviceHostId,
    deviceId: DeviceId,
    state: DeviceRuntimeState,
    action: MobileActionName,
    refusalReason: MobileRefusalReason,
    message: string,
    session?: string,
  ): MobileActionResult => ({
    outcome: "refused",
    action,
    target: identityOf(hostId, deviceId, state, session),
    refusalReason,
    message,
    ...(refusalReason === "sensitive_egress_locked"
      ? { evidenceSuppressed: true, suppressionReason: "sensitive_egress_locked" }
      : {}),
  });

  const enterSensitiveInterval: DeviceActionRunner["enterSensitiveInterval"] = Effect.fn(
    "DeviceActionRunner.enterSensitiveInterval",
  )(function* (input) {
    const state = getOrCreate(input.hostId, input.deviceId);
    const lockId = `sensitive-${++nextLockOrdinal}`;
    const enteredAt = yield* Clock.currentTimeMillis;
    state.sensitiveLocks.set(lockId, { reason: input.reason, enteredAt });
    return {
      lockId,
      release: Effect.sync(() => {
        state.sensitiveLocks.delete(lockId);
      }),
    } satisfies MobileSensitiveLockGuard;
  });

  const withSensitiveLock: DeviceActionRunner["withSensitiveLock"] = (input, effect) =>
    Effect.acquireUseRelease(
      enterSensitiveInterval(input),
      () => effect,
      (guard) => guard.release,
    );

  const isSensitiveLocked: DeviceActionRunner["isSensitiveLocked"] = (input) =>
    Effect.sync(() => {
      const state = devices.get(deviceKey(input.hostId, input.deviceId));
      return state !== undefined && state.sensitiveLocks.size > 0;
    });

  const targetState: DeviceActionRunner["targetState"] = (input) =>
    Effect.sync(() => {
      const state = getOrCreate(input.hostId, input.deviceId);
      return {
        hostId: input.hostId,
        deviceId: input.deviceId,
        controlGeneration: state.controlGeneration,
        observationRevision: state.observationRevision,
        ...(state.refsGeneration !== undefined ? { refsGeneration: state.refsGeneration } : {}),
        sensitiveLocked: state.sensitiveLocks.size > 0,
      };
    });

  const bumpControlGeneration: DeviceActionRunner["bumpControlGeneration"] = (input) =>
    Effect.sync(() => {
      const state = getOrCreate(input.hostId, input.deviceId);
      state.controlGeneration += 1;
      state.refsGeneration = undefined;
      return state.controlGeneration;
    });

  const checkPreconditions = (
    request: MobileDeviceActionExecutionRequest,
    state: DeviceRuntimeState,
    built: BuiltCommand,
    session?: string,
  ): MobileActionResult | undefined => {
    if (request.signal?.aborted) {
      return makeRefused(
        request.hostId,
        request.deviceId,
        state,
        request.action.type,
        "cancelled",
        "Action was cancelled before dispatch.",
        session,
      );
    }
    if (
      request.expectedControlGeneration !== undefined &&
      request.expectedControlGeneration !== state.controlGeneration
    ) {
      return makeRefused(
        request.hostId,
        request.deviceId,
        state,
        request.action.type,
        "control_generation_mismatch",
        `Stale controlGeneration ${request.expectedControlGeneration}; current controlGeneration is ${state.controlGeneration}.`,
        session,
      );
    }
    if (
      request.expectedObservationRevision !== undefined &&
      request.expectedObservationRevision !== state.observationRevision
    ) {
      return makeRefused(
        request.hostId,
        request.deviceId,
        state,
        request.action.type,
        "stale_observation_revision",
        `Stale observationRevision ${request.expectedObservationRevision}; current observationRevision is ${state.observationRevision}. Take a fresh snapshot first.`,
        session,
      );
    }
    if (!built.ok) {
      return makeRefused(
        request.hostId,
        request.deviceId,
        state,
        request.action.type,
        built.refusalReason,
        built.message,
        session,
      );
    }
    if (built.isObservation && state.sensitiveLocks.size > 0) {
      return makeRefused(
        request.hostId,
        request.deviceId,
        state,
        request.action.type,
        "sensitive_egress_locked",
        `Observation '${request.action.type}' is suppressed while a sensitive interval is active on this device.`,
        session,
      );
    }
    return undefined;
  };

  const execute: DeviceActionRunner["execute"] = (request) =>
    Effect.scoped(
      Effect.gen(function* () {
        const state = getOrCreate(request.hostId, request.deviceId);
        // Fast pre-queue validation so obviously cancelled, stale, or locked calls never wait in queue.
        const preBuilt = buildAgentDeviceCommandArgs(request.action, [], {
          sensitiveLocked: state.sensitiveLocks.size > 0,
        });
        const earlyRefusal = checkPreconditions(request, state, preBuilt);
        if (earlyRefusal) return earlyRefusal;

        // Wait for the per-device serial queue; aborting while queued refuses cleanly without dispatch.
        const acquired =
          request.signal === undefined
            ? yield* state.queue.takeScoped(1).pipe(Effect.as(true))
            : yield* Effect.raceFirst(
                state.queue.takeScoped(1).pipe(Effect.as(true)),
                awaitAbortSignal(request.signal).pipe(Effect.as(false)),
              );
        if (!acquired || request.signal?.aborted) {
          return makeRefused(
            request.hostId,
            request.deviceId,
            state,
            request.action.type,
            "cancelled",
            "Queued action was cancelled before dispatch.",
          );
        }

        // Re-check every precondition under the per-device queue permit before resolving/dispatching.
        const lockedAtRun = state.sensitiveLocks.size > 0;
        const checkedBuilt = buildAgentDeviceCommandArgs(request.action, [], {
          sensitiveLocked: lockedAtRun,
        });
        const postQueueRefusal = checkPreconditions(request, state, checkedBuilt);
        if (postQueueRefusal) return postQueueRefusal;

        const target = yield* request.resolveTarget;

        // Last check before external process dispatch: an abort during target setup is still pre-dispatch.
        if (request.signal?.aborted) {
          return makeRefused(
            request.hostId,
            request.deviceId,
            state,
            request.action.type,
            "cancelled",
            "Action was cancelled before dispatch.",
            target.session,
          );
        }

        const effectiveSensitiveLocked = state.sensitiveLocks.size > 0;
        const built = buildAgentDeviceCommandArgs(request.action, target.targetArgs, {
          sensitiveLocked: effectiveSensitiveLocked,
        });
        const finalRefusal = checkPreconditions(request, state, built, target.session);
        if (finalRefusal || !built.ok) {
          return (
            finalRefusal ??
            makeRefused(
              request.hostId,
              request.deviceId,
              state,
              request.action.type,
              "invalid_arguments",
              "Action arguments could not be encoded.",
              target.session,
            )
          );
        }

        const suppressEvidence = effectiveSensitiveLocked || built.selfSensitive;
        const startedAt = yield* Clock.currentTimeMillis;

        const runDispatch = executor.execute({
          hostId: target.hostId,
          deviceId: target.deviceId,
          platform: target.platform,
          session: target.session,
          command: built.command,
          args: built.args,
          ...(built.stdin !== undefined ? { stdin: built.stdin } : {}),
          ...(target.cwd !== undefined ? { cwd: target.cwd } : {}),
          timeoutMs: request.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS,
          signal: request.signal,
        });

        const execResult = built.selfSensitive
          ? yield* withSensitiveLock(
              {
                hostId: request.hostId,
                deviceId: request.deviceId,
                reason: "sensitive_text_entry",
              },
              runDispatch,
            )
          : yield* runDispatch;

        const finishedAt = yield* Clock.currentTimeMillis;
        const completedAt = DateTime.formatIso(yield* DateTime.now);
        const durationMs = Math.max(0, finishedAt - startedAt);
        const classified = classifyAgentDeviceResult(
          built.command,
          request.action.type,
          execResult,
        );

        const producedFreshObservation =
          !suppressEvidence &&
          built.producesObservation &&
          (classified.outcome === "delivered" ||
            (classified.outcome === "partial" && classified.snapshot !== undefined));

        if (producedFreshObservation) {
          state.observationRevision += 1;
          if (classified.refsGeneration !== undefined) {
            state.refsGeneration = classified.refsGeneration;
          }
        } else if (classified.refsGeneration !== undefined && !suppressEvidence) {
          state.refsGeneration = classified.refsGeneration;
        }

        const evidence: MobileActionEvidence | undefined = suppressEvidence
          ? undefined
          : {
              ...(classified.parsedJson !== undefined ? { rawJson: classified.parsedJson } : {}),
              ...(execResult.stdout.length > 0 ? { stdout: truncateText(execResult.stdout) } : {}),
              ...(execResult.stderr.length > 0 ? { stderr: truncateText(execResult.stderr) } : {}),
              ...(classified.snapshot !== undefined ? { snapshot: classified.snapshot } : {}),
              durationMs,
              completedAt,
            };

        return {
          outcome: classified.outcome,
          action: request.action.type,
          target: identityOf(request.hostId, request.deviceId, state, target.session),
          ...(classified.refusalReason !== undefined
            ? { refusalReason: classified.refusalReason }
            : {}),
          ...(classified.message !== undefined ? { message: classified.message } : {}),
          agentDeviceStatus: classified.agentDeviceStatus,
          ...(suppressEvidence
            ? {
                evidenceSuppressed: true,
                suppressionReason: "sensitive_egress_locked",
              }
            : { evidence }),
        } satisfies MobileActionResult;
      }),
    );

  return {
    execute,
    targetState,
    bumpControlGeneration,
    enterSensitiveInterval,
    withSensitiveLock,
    isSensitiveLocked,
  };
};
