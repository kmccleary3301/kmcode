import {
  ProviderDriverKind,
  type OrchestrationV2ProviderCapabilities,
  type ProviderInstanceId,
  type RuntimeMode,
} from "@t3tools/contracts";
import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { acpPermissionDisposition } from "@t3tools/provider-acp/server/clientPolicy";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilities,
  makeAcpAdapter,
  type AcpAdapterFlavor,
  type AcpAdapterRuntimeInput,
} from "@t3tools/provider-acp/server/adapter";

import type { GrokSettings } from "../../provider/GrokSettings.ts";
import {
  applyGrokAcpModelSelection,
  currentGrokModelIdFromSessionSetup,
  currentGrokReasoningEffortFromSessionSetup,
  grokApprovalOptions,
  makeGrokAcpRuntime,
  resolveGrokAcpBaseModelId,
} from "../../provider/acp/GrokAcpSupport.ts";
import {
  extractGrokPlanMarkdownFromToolCallData,
  extractXAiAcpBackgroundTaskCompletion,
  extractXAiAcpBackgroundToolMutation,
  extractXAiAcpKilledBackgroundTasks,
  extractXAiAcpSubagentEndNotice,
  extractXAiAcpSubagentUpdate,
  extractXAiAskUserQuestionIdentity,
  extractXAiAskUserQuestions,
  extractXAiExitPlanMarkdown,
  extractXAiMonitorTaskId,
  isXAiPersistentMonitor,
  isXAiTaskCompletedWakeNotification,
  makeXAiAskUserQuestionCancelledResponse,
  makeXAiAskUserQuestionResponse,
  makeXAiExitPlanModeCapturedResponse,
  normalizeXAiAcpToolCallState,
  registerXAiBackgroundTaskTracking,
  registerXAiSubagentFinished,
  XAiAskUserQuestionRequest,
  XAiExitPlanModeRequest,
  XAiPromptFailureText,
  xAiRateLimitedErrorCode,
} from "../../provider/acp/XAiAcpExtension.ts";

const GROK_DRIVER = ProviderDriverKind.make("grok");
const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
const isXAiPromptFailureText = Schema.is(XAiPromptFailureText);

export const GrokProviderCapabilities = {
  ...AcpProviderCapabilities,
  sessions: {
    ...AcpProviderCapabilities.sessions,
    supportsModelSwitchInSession: true,
  },
  threads: {
    ...AcpProviderCapabilities.threads,
    canReadThreadSnapshot: true,
    canForkThread: false,
    canForkFromTurn: false,
  },
  tools: {
    ...AcpProviderCapabilities.tools,
    supportsMcpTools: true,
  },
  subagents: {
    ...AcpProviderCapabilities.subagents,
    supportsSubagents: true,
    exposesSubagentThreadIds: true,
    emitsSubagentLifecycle: true,
  },
  checkpointing: {
    ...AcpProviderCapabilities.checkpointing,
    providerCanReadConversationSnapshot: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

export interface GrokAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly settings: GrokSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly hostPlatform: NodeJS.Platform;
  readonly selfInvocation: SelfInvocation;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapter>[0]["nativeLogging"];
  readonly continuationRequests?: Parameters<typeof makeAcpAdapter>[0]["continuationRequests"];
  readonly makeRuntime?: (
    input: AcpAdapterRuntimeInput,
  ) => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    Scope.Scope
  >;
}

const registerGrokAcpExtensions: NonNullable<AcpAdapterFlavor["registerExtensions"]> = ({
  runtime,
  requestUserInput,
  applyBackgroundTaskMutation,
  finishSubagent,
  captureProposedPlan,
  lastProposedPlanMarkdown,
}) =>
  registerXAiBackgroundTaskTracking(runtime, (mutation) =>
    applyBackgroundTaskMutation({
      sessionId: mutation.sessionId,
      taskId: mutation.taskId,
      status: mutation.status,
      ...(mutation.output === undefined ? {} : { output: mutation.output }),
      ...(mutation.report === undefined ? {} : { report: mutation.report }),
    }),
  ).pipe(
    Effect.andThen(registerXAiSubagentFinished(runtime, finishSubagent)),
    Effect.andThen(
      Effect.forEach(
        ["x.ai/ask_user_question", "_x.ai/ask_user_question"] as const,
        (method) =>
          runtime.handleExtRequest(method, XAiAskUserQuestionRequest, (params, requestContext) => {
            const identity = extractXAiAskUserQuestionIdentity(params);
            const questions = extractXAiAskUserQuestions(params).map((question) => ({
              id: question.id,
              header: question.header,
              question: question.question,
              options: [...question.options],
            }));
            return requestUserInput(
              {
                nativeItemId: `${identity.sessionId}:xai-question:${identity.toolCallId}`,
                nativeRequestId: identity.toolCallId,
                questions,
              },
              requestContext,
            ).pipe(
              Effect.flatMap(({ acknowledgeNativeResponse, answers }) =>
                Effect.succeed(
                  answers === null
                    ? makeXAiAskUserQuestionCancelledResponse()
                    : makeXAiAskUserQuestionResponse(params, answers),
                ).pipe(Effect.tap(() => acknowledgeNativeResponse)),
              ),
            );
          }),
        { discard: true },
      ),
    ),
    Effect.andThen(
      Effect.forEach(
        ["x.ai/exit_plan_mode", "_x.ai/exit_plan_mode"] as const,
        (method) =>
          runtime.handleExtRequest(method, XAiExitPlanModeRequest, (params) =>
            Effect.gen(function* () {
              const fallback = yield* lastProposedPlanMarkdown;
              yield* captureProposedPlan({
                planMarkdown: extractXAiExitPlanMarkdown(params, fallback),
              });
              return makeXAiExitPlanModeCapturedResponse();
            }),
          ),
        { discard: true },
      ),
    ),
  );

export function grokLaunchRuntimeMode(
  runtimePolicy: AcpAdapterRuntimeInput["runtimePolicy"],
): RuntimeMode {
  return runtimePolicy.approvalPolicy === undefined && runtimePolicy.sandboxPolicy === undefined
    ? runtimePolicy.runtimeMode
    : "approval-required";
}

export function makeGrokAcpAdapterFlavor(options: GrokAdapterOptions): AcpAdapterFlavor {
  return {
    driver: GROK_DRIVER,
    runtimeHarness: "Grok",
    capabilities: GrokProviderCapabilities,
    interruptPromptOnCancel: false,
    restartRuntimeAfterInterrupt: true,
    terminateRuntimeProcessGroupOnInterrupt: true,
    preserveRuntimeOnSettledInterrupt: true,
    supportsImagePrompts: true,
    supportsCompaction: true,
    resolveModelId: (selection) => resolveGrokAcpBaseModelId(selection.model),
    applyModelSelection: Effect.fn("GrokAdapter.applyModelSelection")(function* ({
      runtime,
      startResult,
      modelSelection,
    }: Parameters<NonNullable<AcpAdapterFlavor["applyModelSelection"]>>[0]) {
      const legacy = startResult.initializeResult.protocolVersion === 1;
      const configOptions = legacy ? [] : yield* runtime.getConfigOptions;
      const configuredModel = configOptions.find(
        (option) => option.category === "model",
      )?.currentValue;
      const currentModelId = legacy
        ? currentGrokModelIdFromSessionSetup(startResult.sessionSetupResult)
        : typeof configuredModel === "string"
          ? configuredModel
          : undefined;
      const requestedEffort = modelSelection.options?.find(
        (option) => option.id === "reasoningEffort",
      )?.value;
      const requestedReasoningEffort =
        typeof requestedEffort === "string" ? requestedEffort : undefined;
      return yield* applyGrokAcpModelSelection({
        runtime:
          legacy || requestedReasoningEffort !== undefined
            ? runtime
            : { setSessionModel: (model) => runtime.setModel(model).pipe(Effect.as({})) },
        currentModelId,
        currentReasoningEffort: currentGrokReasoningEffortFromSessionSetup(
          startResult.sessionSetupResult,
        ),
        requestedModelId: resolveGrokAcpBaseModelId(modelSelection.model),
        requestedReasoningEffort,
        mapError: (cause) => cause,
      });
    }),
    makeRuntime:
      options.makeRuntime ??
      Effect.fn("GrokAdapter.makeRuntime")(function* ({
        runtimePolicy,
        processEnvironment,
        ...input
      }) {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        return yield* makeGrokAcpRuntime({
          ...input,
          interruptPromptOnCancel: input.interruptPromptOnCancel ?? false,
          binaryPath: options.settings.binaryPath,
          environment: { ...options.environment, ...processEnvironment },
          childProcessSpawner,
          processGroupPlatform: options.hostPlatform,
          runtimeMode: grokLaunchRuntimeMode(runtimePolicy),
        });
      }),
    permissionDisposition: (policy, request) =>
      grokLaunchRuntimeMode(policy) === "auto" ? "ask" : acpPermissionDisposition(policy, request),
    approvalOptions: grokApprovalOptions,
    promptFailure: (cause) =>
      makeProviderFailure({
        cause,
        ...(isAcpRequestError(cause)
          ? {
              message: isXAiPromptFailureText(cause.cause)
                ? cause.cause.message
                : cause.errorMessage,
              code: String(cause.code),
              class: cause.code === xAiRateLimitedErrorCode ? "usage_limit" : "provider_error",
            }
          : { class: "provider_error" }),
      }),
    registerExtensions: registerGrokAcpExtensions,
    extractSubagentUpdate: extractXAiAcpSubagentUpdate,
    extractSubagentEndNotice: extractXAiAcpSubagentEndNotice,
    normalizeToolCall: normalizeXAiAcpToolCallState,
    extractProposedPlanMarkdown: (toolCall) =>
      extractGrokPlanMarkdownFromToolCallData(toolCall.data, {
        platform: options.hostPlatform,
        environment: options.environment,
      }),
    extractBackgroundTaskId: extractXAiMonitorTaskId,
    extractBackgroundToolMutation: extractXAiAcpBackgroundToolMutation,
    extractBackgroundTaskCompletion: (toolCall) => [
      ...extractXAiAcpBackgroundTaskCompletion(toolCall),
      ...extractXAiAcpKilledBackgroundTasks(toolCall),
    ],
    isPersistentBackgroundTool: isXAiPersistentMonitor,
    isProviderWakeNotification: isXAiTaskCompletedWakeNotification,
    deferFinalizeForBackgroundWork: true,
    enablePostSettleContinuation: true,
  };
}

export function makeGrokAdapter(options: GrokAdapterOptions) {
  return makeAcpAdapter({
    instanceId: options.instanceId,
    flavor: makeGrokAcpAdapterFlavor(options),
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    ...(options.continuationRequests === undefined
      ? {}
      : { continuationRequests: options.continuationRequests }),
  });
}
