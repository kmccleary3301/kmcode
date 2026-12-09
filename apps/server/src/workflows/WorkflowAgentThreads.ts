import * as Crypto from "effect/Crypto";
import { Hex } from "effect/encoding";
import {
  CommandId,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { subagentResultForRun } from "../orchestration-v2/SubagentProjection.ts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { OrchestratorCommandRejectedError } from "../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { isProjectPath, WorkflowAgentError, WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowStore from "./WorkflowStore.ts";

const WAIT_SLICE = Duration.minutes(10);

// A message refused before it was stored says why (such as its length), so the script can fix it.
const isRejected = Schema.is(OrchestratorCommandRejectedError);
const isLaunchError = Schema.is(ThreadLaunch.ThreadLaunchError);
const refusalOf = (cause: unknown): string | undefined =>
  isRejected(cause)
    ? typeof cause.cause === "string"
      ? cause.cause
      : undefined
    : isLaunchError(cause)
      ? refusalOf(cause.cause)
      : undefined;

const failed = (reason: string) => (cause: unknown) =>
  new WorkflowAgentError({
    reason: `${reason}: ${refusalOf(cause) ?? (cause instanceof Error ? cause.message : String(cause))}`,
  });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const crypto = yield* Crypto.Crypto;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const projectIdOf = Effect.fn("WorkflowAgentThreads.projectIdOf")(function* (project: string) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(found))
      return yield* new WorkflowAgentError({ reason: `No project is registered at ${project}.` });
    return found.value.id;
  });

  const projectDefaults = Effect.fn("WorkflowAgentThreads.projectDefaults")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(project))
      return yield* new WorkflowAgentError({ reason: `Project ${projectId} was not found.` });
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failed("Could not read settings")),
    );
    return resolveProjectSettings(current, projectId, project.value).settings;
  });

  return WorkflowAgents.of({
    start: Effect.fn("WorkflowAgentThreads.start")(function* (input) {
      const digest = yield* crypto
        .digest("SHA-256", new TextEncoder().encode(input.key))
        .pipe(Effect.mapError(failed("Could not hash workflow agent identity")));
      const identity = Hex.encode(digest).slice(0, 32);
      const commandId = CommandId.make(`workflow:${identity}:start`);
      const messageId = MessageId.make(`workflow:${identity}:message`);
      const prompt =
        input.outputSchema === undefined
          ? input.prompt
          : `${input.prompt}\n\nReturn only valid JSON matching this schema:\n${WorkflowStore.jsonText(input.outputSchema)}`;
      if (input.thread !== undefined) {
        const threadId = ThreadId.make(input.thread);
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(failed("Could not read the thread")));
        if (shell === null || shell.deletedAt !== null)
          return yield* new WorkflowAgentError({
            reason: `Thread ${input.thread} no longer exists.`,
          });
        const sent = yield* threads
          .sendToThread({
            projectId: shell.projectId,
            commandId,
            threadId,
            messageId,
            text: prompt,
            attachments: [],
            mode: "queue",
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(failed("Could not send to the thread")));
        return {
          threadId,
          turnId: sent.run.id,
          ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        };
      }
      if (input.project === undefined)
        return yield* new WorkflowAgentError({
          reason: "An agent step needs a project to start in, or a thread to continue.",
        });
      const projectId = yield* projectIdOf(input.project);
      const defaults = yield* projectDefaults(projectId);
      const modelSelection: ModelSelection | undefined =
        input.model === undefined
          ? (defaults.defaultModelSelection ?? undefined)
          : {
              instanceId: ProviderInstanceId.make(input.model.instanceId),
              model: input.model.model,
              ...(input.model.options === undefined ? {} : { options: input.model.options }),
            };
      if (modelSelection === undefined)
        return yield* new WorkflowAgentError({
          reason: `Project ${input.project} has no default model.`,
        });
      const launched = yield* launches
        .launch({
          commandId,
          threadId: ThreadId.make(`workflow:${identity}`),
          projectId,
          title: input.title,
          modelSelection,
          runtimeMode: input.launch?.runtimeMode ?? defaults.defaultRuntimeMode,
          interactionMode: input.launch?.interactionMode ?? "default",
          workspaceStrategy: input.launch?.workspace ?? { type: "root" },
          initialMessage: {
            messageId,
            text: prompt,
            attachments: [],
          },
          workflowRun: {
            environmentId,
            runId: input.origin.runId,
            workflow: input.origin.workflow,
            step: input.origin.step,
          },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failed("Could not start the thread")));
      const run = launched.projection.runs.find(
        (candidate) => candidate.userMessageId === messageId,
      );
      if (run === undefined)
        return yield* new WorkflowAgentError({
          reason: "The new thread has no run for its initial message.",
        });
      return {
        threadId: launched.threadId,
        turnId: run.id,
        startedAt: DateTime.toEpochMillis(yield* DateTime.now),
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
      };
    }),
    result: Effect.fn("WorkflowAgentThreads.result")(function* (turn) {
      const threadId = ThreadId.make(turn.threadId);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null)
        return yield* new WorkflowAgentError({
          reason: `Thread ${turn.threadId} no longer exists.`,
        });
      while (true) {
        const waited = yield* threads
          .waitForThread({
            projectId: shell.projectId,
            threadId,
            runId: RunId.make(turn.turnId),
            timeoutMs: Duration.toMillis(WAIT_SLICE),
          })
          .pipe(Effect.mapError(failed("Could not wait for the turn")));
        if (waited.timedOut || waited.run === null) continue;
        const run = waited.run;
        if (run.status !== "completed")
          return {
            ending: run.status === "failed" ? ("failed" as const) : ("stopped" as const),
            detail: run.status,
            reply: "",
          };
        const records = yield* threads
          .getThreadRecords(threadId, ["messages", "turnItems"], {
            messageRoles: ["assistant"],
            messageRunIds: [run.id],
            turnItemRunId: run.id,
            turnItemTypes: ["assistant_message", "error"],
          })
          .pipe(Effect.mapError(failed("Could not read the turn reply")));
        const reply = subagentResultForRun(records, run).text;
        if (turn.outputSchema === undefined)
          return { ending: "completed" as const, detail: "", reply };
        const output = yield* Effect.result(
          Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(reply),
        );
        return {
          ending: "completed" as const,
          detail: "",
          reply,
          ...(output._tag === "Success" ? { output: output.success } : {}),
        };
      }
    }),
    interrupt: Effect.fn("WorkflowAgentThreads.interrupt")(function* (target) {
      const threadId = ThreadId.make(target.threadId);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) return "ended" as const;
      const result = yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(
            `workflow:interrupt:${yield* crypto.randomUUIDv4.pipe(Effect.orDie)}`,
          ),
          reason: "Its workflow run was cancelled",
          ...(target.turnId === undefined ? {} : { runId: RunId.make(target.turnId) }),
        })
        .pipe(Effect.mapError(failed("Could not stop the thread")));
      return result.type === "interrupt_requested" ? ("stopped" as const) : ("ended" as const);
    }),
  });
});

export const layer = Layer.effect(WorkflowAgents, make);
