import {
  CommandId,
  linkOriginIsFenced,
  MessageId,
  ThreadId,
  OrchestratorMcpFailure,
  ProjectId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { outputRequestProblem } from "../../../orchestration-v2/runOutput.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadImportService from "../../../orchestration-v2/ThreadImportService.ts";
import * as HandoffImport from "../../../peer/handoff/HandoffImport.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import { mutateProjectWithClone } from "../../../project/ProjectMutation.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as Repositories from "../../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import * as DelegatedTaskModes from "../../delegatedTaskModes.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as SpawnGroup from "../../spawnGroup.ts";
import {
  loadCaller,
  newCommandId,
  readCaller,
  resolveProjectId,
  unavailable,
} from "../../threadAccess.ts";
import { ThreadToolkit } from "../thread/tools.ts";
import { ProjectToolkit } from "./tools.ts";

function projectFailure(error: Project.ProjectServiceError) {
  if (error._tag === "ProjectOperationError") return unavailable();
  const message =
    error._tag === "ProjectNotFoundError"
      ? "The project was not found."
      : error._tag === "ProjectConflictError"
        ? "The workspace is already registered to a project."
        : "The project is not empty; force=true is required to delete it.";
  return new OrchestratorMcpFailure({ code: "invalid_request", message });
}

/**
 * An existing checkout a launch may bind: one of the project's own git
 * worktrees. Without this check a launch could point an agent at any directory
 * on the machine.
 */
const assertProjectWorktree = Effect.fn("mcp.assertProjectWorktree")(function* (
  workspaceRoot: string,
  worktreePath: string,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const real = (path: string) => fileSystem.realPath(path).pipe(Effect.orElseSucceed(() => null));
  const worktrees = yield* git.listWorktreePaths(workspaceRoot).pipe(
    Effect.flatMap((paths) => Effect.forEach(paths, real)),
    Effect.map((paths) => paths.filter((resolved) => resolved !== null)),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
  const resolvedWorktreePath = yield* real(worktreePath);
  if (resolvedWorktreePath === null || !worktrees.includes(resolvedWorktreePath))
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        "worktreePath must be one of the project's git worktrees. t3_worktree_list shows them.",
    });
});

/** Stable per caller and key so the thread launch service can replay its accepted receipt. */
const launchCommandId = Effect.fn("mcp.launchCommandId")(function* (
  namespace: string,
  key: string,
) {
  const crypto = yield* Crypto.Crypto;
  // @effect-diagnostics-next-line preferSchemaOverJson:off - keep caller namespace and key unambiguous.
  const bytes = new TextEncoder().encode(JSON.stringify([namespace, key]));
  const digest = yield* crypto.digest("SHA-256", bytes).pipe(Effect.mapError(unavailable));
  return CommandId.make(`mcp:launch:${Hex.encode(digest)}`);
});

const access = Effect.gen(function* () {
  yield* readCaller();
  return yield* Project.ProjectService;
});
const buildHandlers = (
  providerRegistry: ProviderRegistry.ProviderRegistry["Service"],
  settingsService: ServerSettings.ServerSettingsService["Service"],
): McpToolAccess.Handlers<(typeof ProjectToolkit)["tools"]> => ({
  t3_thread_launch: McpToolAccess.afterForwarding(
    McpToolAccess.startsThreads(
      (input) => input,
      (input, { runtimeMode, interactionMode, linkOrigin }) =>
        Effect.gen(function* () {
          const context = yield* readCaller();
          const { caller, scope } = context;
          const sender = scope.client?.linked === true ? scope.client.linkedSender : undefined;
          if (
            sender !== undefined &&
            input.delegatedFrom !== undefined &&
            (input.delegatedFrom.environmentId !== sender.environmentId ||
              input.delegatedFrom.threadId !== sender.threadId)
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "delegatedFrom must match the linked caller authenticated for this request.",
            });
          }
          const delegatedFrom =
            sender !== undefined && input.delegatedFrom !== undefined ? sender : undefined;
          const commandId =
            input.clientRequestId === undefined
              ? yield* newCommandId()
              : yield* launchCommandId(scope.requestNamespace, input.clientRequestId);
          const threadId = ThreadId.make(commandId);
          const messageId = MessageId.make(commandId);
          const existingLaunch =
            input.clientRequestId === undefined
              ? undefined
              : yield* context.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
          const replayThread =
            existingLaunch !== undefined &&
            existingLaunch !== null &&
            existingLaunch.deletedAt === null
              ? existingLaunch
              : undefined;
          const replaying = replayThread !== undefined;
          const attachments = input.attachments ?? [];
          const schemaProblem =
            input.outputSchema === undefined
              ? null
              : outputRequestProblem(input.outputSchema, {
                  text: input.message ?? "",
                  attachments: input.attachments,
                });
          if (
            schemaProblem !== null ||
            (input.outputSchema !== undefined && !input.message?.trim())
          )
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: schemaProblem ?? "outputSchema needs a message that asks for the result.",
            });
          if (
            !replaying &&
            attachments.some((attachment) => !Claims.attachmentIsPendingUpload(attachment))
          )
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "A new thread accepts only pending attachment uploads.",
            });
          if (
            !replaying &&
            input.scratch === true &&
            (input.projectId !== undefined || input.workspaceStrategy !== undefined)
          )
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "scratch:true picks its own project and folder; omit projectId and workspaceStrategy.",
            });
          const projectId =
            replayThread?.projectId ??
            (input.scratch === true
              ? (yield* ManagedProjectFolders.ManagedProjectFolders.pipe(
                  Effect.flatMap((folders) => folders.ensureScratchProject),
                  Effect.mapError(
                    (error) =>
                      new OrchestratorMcpFailure({
                        code: "orchestration_error",
                        message: error.message,
                      }),
                  ),
                )).projectId
              : yield* resolveProjectId(context, input.projectId));
          const readProject = Project.ProjectService.pipe(
            Effect.flatMap((projects) => projects.getById(projectId)),
            Effect.mapError(unavailable),
            Effect.map(Option.getOrUndefined),
          );
          if (!replaying && input.workspaceStrategy?.type === "existing_worktree") {
            const project = yield* readProject;
            if (project === undefined)
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "The project was not found.",
              });
            yield* assertProjectWorktree(
              project.workspaceRoot,
              input.workspaceStrategy.worktreePath,
            );
          }

          const projectDefaults =
            caller === undefined
              ? yield* settingsService.getSettings.pipe(
                  Effect.mapError(unavailable),
                  Effect.flatMap((settings) =>
                    Effect.map(
                      readProject,
                      (project) => resolveProjectSettings(settings, projectId, project).settings,
                    ),
                  ),
                )
              : undefined;
          const modelSelection =
            replayThread?.modelSelection ??
            input.modelSelection ??
            caller?.modelSelection ??
            projectDefaults?.defaultModelSelection ??
            (yield* readProject)?.defaultModelSelection ??
            undefined;
          if (modelSelection === undefined)
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "Pass modelSelection: the project has no default model. orchestrator_capabilities lists providers and models.",
            });
          let startedRuntimeMode = runtimeMode;
          if (!replaying) {
            const providers = yield* providerRegistry.getProviders;
            const provider = providers.find(
              (candidate) => candidate.instanceId === modelSelection.instanceId,
            );
            yield* DelegatedTaskModes.refuseAgentModePick({
              callerRuntimeMode: runtimeMode,
              picked: input.modelSelection?.options,
              descriptors: DelegatedTaskModes.providerOptionDescriptors(provider),
              held:
                caller?.modelSelection.instanceId === modelSelection.instanceId
                  ? caller.modelSelection.options
                  : undefined,
            });
            const target = {
              modelSelection,
              supportedRuntimeModes: provider?.supportedRuntimeModes,
            };
            const mode = OrchestratorMcpService.resolveRuntimeMode(
              runtimeMode,
              projectDefaults !== undefined && input.runtimeMode === undefined
                ? projectDefaults.defaultRuntimeMode
                : input.runtimeMode,
              target,
            );
            if (projectDefaults !== undefined && input.runtimeMode === undefined) {
              // A configured default stays within both the client's ceiling and
              // provider capabilities; if unsupported, step down within that ceiling.
              const defaultCeiling = yield* OrchestratorMcpService.resolveRuntimeMode(
                runtimeMode,
                projectDefaults.defaultRuntimeMode,
              ).pipe(Effect.orElseSucceed(() => runtimeMode));
              startedRuntimeMode = yield* mode.pipe(
                Effect.catch(() =>
                  OrchestratorMcpService.resolveRuntimeMode(defaultCeiling, undefined, target),
                ),
              );
            } else {
              startedRuntimeMode = yield* mode;
            }
          }

          const result = yield* ThreadMessageIntake.launchThread({
            commandId,
            threadId,
            projectId,
            title: input.title,
            ...(input.generateTitle === true ? { generateTitle: true } : {}),
            modelSelection,
            runtimeMode: startedRuntimeMode,
            interactionMode,
            ...(linkOrigin === undefined ? {} : { linkOrigin }),
            workspaceStrategy: input.workspaceStrategy ?? { type: "root" },
            ...(caller?.toolOverrides === undefined ? {} : { toolOverrides: caller.toolOverrides }),
            // Some clients send empty strings for optional messages; that starts no provider turn.
            ...(!input.message?.trim() && attachments.length === 0
              ? {}
              : {
                  initialMessage: {
                    messageId,
                    ...(caller === undefined ? {} : { senderThreadId: caller.id }),
                    text: input.message ?? "",
                    attachments,
                    ...(input.outputSchema === undefined
                      ? {}
                      : { outputSchema: input.outputSchema }),
                  },
                }),
            createdBy: "agent",
            creationSource: "mcp",
            ...(delegatedFrom === undefined ? {} : { delegatedFrom }),
          }).pipe(
            Effect.mapError((error) =>
              error._tag === "AttachmentClaimError"
                ? new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: error.message,
                  })
                : error._tag === "ThreadLaunchError" &&
                    Schema.is(
                      ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
                    )(error.cause)
                  ? new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: error.cause.message,
                    })
                  : unavailable(),
            ),
          );
          const thread = result.projection.thread;
          const run = result.projection.runs.find((run) => run.userMessageId === messageId);
          // A retry leaves the thread's group to the user. One that raced the first call only
          // shows as resumed.
          if (caller !== undefined && !replaying && !result.resumed)
            yield* SpawnGroup.groupSpawnedThread(scope, context.threads, caller.id, (group) =>
              SpawnGroup.joinSpawnGroup(context.threads, thread.id, group),
            );
          return {
            threadId: thread.id,
            link: McpInvocationContext.threadLinkFor(scope, thread.id, thread.title),
            projectId: thread.projectId,
            modelSelection: thread.modelSelection,
            runId: run?.id ?? null,
            status: run?.status ?? null,
          };
        }),
      "stamped",
    ),
    (input, environmentId, launched) =>
      Effect.gen(function* () {
        const { scope, threads, caller } = yield* loadCaller();
        const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
        // A task there belongs to its run here, not to a group.
        if (caller === undefined || Option.isNone(forwarding) || input.delegatedFrom !== undefined)
          return launched;
        // The machine there refuses while its Thread groups is off, and an older one has no such tool.
        yield* SpawnGroup.groupSpawnedThread(
          scope,
          threads,
          caller.id,
          (group) =>
            forwarding.value.call(scope, ThreadToolkit.tools.t3_thread_group, environmentId, {
              threadId: launched.threadId,
              action: "group",
              group,
            }),
          `${environmentId}:${launched.threadId}`,
        );
        return launched;
      }).pipe(Effect.orElseSucceed(() => launched)),
  ),
  t3_thread_import: McpToolAccess.startsThreads(
    (input) => input,
    (input, { runtimeMode, interactionMode, linkOrigin }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const sender = scope.client?.linkedSender;
        if (
          scope.client?.linked !== true ||
          sender === undefined ||
          sender.environmentId !== input.source.environmentId ||
          sender.threadId !== input.source.threadId ||
          linkOrigin === undefined
        )
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Only the authenticated linked thread can import its handoff.",
          });
        if (input.messages.some((message) => Option.isNone(DateTime.make(message.createdAt))))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Every message needs a createdAt that is a date.",
          });
        const projects = yield* access;
        const project = yield* projects
          .getById(input.projectId)
          .pipe(Effect.mapError(unavailable), Effect.map(Option.getOrUndefined));
        if (project === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The project was not found.",
          });
        if (input.subagentBranches?.length && input.bundle === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Subagent branches require a Git bundle.",
          });
        if (input.worktreePath !== undefined && input.bundle !== undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "A bundle lands in a new worktree; omit worktreePath.",
          });
        if (input.worktreePath !== undefined)
          yield* assertProjectWorktree(project.workspaceRoot, input.worktreePath);
        const cwd = input.worktreePath ?? project.workspaceRoot;
        const { instanceId, options } = input.modelSelection;
        let providers = yield* providerRegistry.getProviders;
        const workspaceSnapshot = providers
          .find((provider) => provider.instanceId === instanceId)
          ?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
        if (
          runtimeMode !== "full-access" &&
          (options?.length ?? 0) > 0 &&
          workspaceSnapshot === undefined
        )
          providers = yield* providerRegistry.refreshWorkspaceSnapshot({ instanceId, cwd });
        const provider = providers.find((candidate) => candidate.instanceId === instanceId);
        yield* DelegatedTaskModes.refuseAgentModePick({
          callerRuntimeMode: runtimeMode,
          picked: options,
          descriptors: DelegatedTaskModes.providerOptionDescriptors(provider),
          held: undefined,
        });
        const offeredMode = yield* DelegatedTaskModes.resolveRuntimeMode(runtimeMode, undefined, {
          modelSelection: input.modelSelection,
          supportedRuntimeModes: provider?.supportedRuntimeModes,
        });
        const imports = yield* ThreadImportService.ThreadImportService;
        const handoffs = yield* HandoffImport.HandoffImport;
        const workspace =
          input.bundle === undefined
            ? undefined
            : handoffs.applyBundle({
                projectId: input.projectId,
                repoRoot: project.workspaceRoot,
                handoffId: input.source.handoffId,
                fenced: linkOriginIsFenced(linkOrigin),
                bundle: input.bundle,
                subagentBranches: input.subagentBranches,
                uploadOwner: McpInvocationContext.pendingUploadOwner(scope),
              });
        // A moved thread keeps its group only where Thread groups is on.
        const { group, ...moved } = input;
        return yield* imports
          .importThread({
            ...moved,
            ...(scope.threadGroups === true && group !== undefined ? { group } : {}),
            runtimeMode: offeredMode,
            interactionMode,
            linkOrigin,
            ...(workspace === undefined ? {} : { workspace }),
          })
          .pipe(
            Effect.mapError((error) =>
              error._tag === "OrchestratorMcpFailure"
                ? error
                : new OrchestratorMcpFailure({
                    code:
                      error._tag === "ThreadImportProjectMismatchError" ||
                      error._tag === "ThreadImportOtherLinkError"
                        ? "invalid_request"
                        : "orchestration_error",
                    message: error.message,
                  }),
            ),
          );
      }),
    "stamped",
  ),
  t3_project_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const projects = yield* access;
      const snapshot = yield* projects.snapshot.pipe(Effect.mapError(unavailable));
      const rows = snapshot.projects.filter((project) => project.deletedAt === null);
      const start = input.cursor ?? 0,
        end = start + (input.limit ?? 20);
      return { projects: rows.slice(start, end), nextCursor: end < rows.length ? end : null };
    }),
  ),
  t3_project_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const projects = yield* access;
      const result = yield* projects.getById(input.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(result))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The project was not found.",
        });
      return result.value;
    }),
  ),
  t3_project_create: McpToolAccess.writesEnvironment(({ workspaceRoot, ...input }) =>
    Effect.gen(function* () {
      const projects = yield* Project.ProjectService;
      if (workspaceRoot === undefined) {
        // Project creation records no model default (only an update does), so
        // reject what this mode would otherwise drop silently.
        if (
          input.scripts !== undefined ||
          input.createWorkspaceRootIfMissing !== undefined ||
          input.defaultModelSelection !== undefined
        )
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "A project started from its title takes only a title; set scripts or defaultModelSelection afterwards with t3_project_update.",
          });
        const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const created = yield* folders
          .createNamedProject({ name: input.title })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
            ),
          );
        const project = yield* projects
          .getById(created.projectId)
          .pipe(
            Effect.mapError(unavailable),
            Effect.flatMap(
              Option.match({ onNone: () => Effect.fail(unavailable()), onSome: Effect.succeed }),
            ),
          );
        return {
          ...project,
          ...(created.commitError === undefined ? {} : { commitError: created.commitError }),
        };
      }
      const commandId = yield* newCommandId();
      return yield* projects
        .create({ ...input, workspaceRoot, commandId, projectId: ProjectId.make(commandId) })
        .pipe(Effect.mapError(projectFailure));
    }),
  ),
  t3_project_update: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const projects = yield* Project.ProjectService;
      return yield* projects
        .update({ ...input, commandId: yield* newCommandId() })
        .pipe(Effect.mapError(projectFailure));
    }),
  ),
  t3_project_delete: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const projects = yield* Project.ProjectService;
      const clones = yield* ProjectCloneTracker.ProjectCloneTracker;
      return yield* mutateProjectWithClone(projects, clones, {
        ...input,
        type: "project.delete",
        commandId: yield* newCommandId(),
      }).pipe(Effect.mapError(projectFailure));
    }),
  ),
  t3_project_clone: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const repositories = yield* Repositories.SourceControlRepositoryService;
      return yield* repositories.cloneRepository(input).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: error.detail,
            }),
        ),
      );
    }),
  ),
});
export const layer = McpToolAccess.toLayer(
  ProjectToolkit,
  Effect.gen(function* () {
    const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
    const settingsService = yield* ServerSettings.ServerSettingsService;
    return buildHandlers(providerRegistry, settingsService);
  }),
);
