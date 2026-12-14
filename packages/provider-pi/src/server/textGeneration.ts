import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { TextGenerationError } from "@t3tools/contracts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import {
  brokenVersionDetail,
  noCompatibilityPolicy,
  type ProviderCompatibilityLookup,
} from "@t3tools/provider-core/server/compatibility";
import { parseGenericCliVersion } from "@t3tools/provider-core/server/snapshotProbe";
import type { OmpSettings, PiSettings } from "../settings.ts";
import { PI_DIALECT, parseOmpVersion, type PiDialect } from "./dialect.ts";

import { makePiRpcConnection, piRecordField, piRecordString, resolvePiModelSlug } from "./rpc.ts";
import { buildPiRpcLaunch, resolvePiLaunchArgs } from "./mcpInjection.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import { isPiThinkingLevel } from "./modelCapabilities.ts";
import { runPiVersionCommand } from "./status.ts";

const PI_TIMEOUT_MS = 180_000;

const isTextGenerationError = Schema.is(TextGenerationError);

// Pi's `errorMessage` is the provider's raw response text and can echo
// credentials, so only a leading HTTP status reaches the error detail.
const providerTurnErrorDetail = (displayName: string, errorMessage: string | undefined) => {
  const status = errorMessage?.match(/^([45]\d\d)\b/)?.[1];
  return status === undefined
    ? `${displayName} could not generate text: the model provider reported an error.`
    : `${displayName} could not generate text: the model provider returned HTTP ${status}.`;
};

export const makePiTextGeneration = Effect.fn("makePiTextGeneration")(function* (
  piSettings: PiSettings | OmpSettings,
  environment: NodeJS.ProcessEnv = process.env,
  compatibility: ProviderCompatibilityLookup = noCompatibilityPolicy,
  dialect: PiDialect = PI_DIALECT,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const runPiJson: TextGenerationOperations.Runner = Effect.fn(
    dialect.binary === "omp" ? "OmpTextGeneration.runJson" : "PiTextGeneration.runPiJson",
  )(
    function* (request) {
      const { operation, cwd, prompt, modelSelection } = request;
      const thinking = getModelSelectionStringOptionValue(modelSelection, "thinking");
      if (thinking !== undefined && isPiThinkingLevel(thinking)) {
        const output = yield* runPiVersionCommand(piSettings, environment, cwd, dialect).pipe(
          Effect.timeoutOption(4_000),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const outputVersion =
          Option.isSome(output) && output.value.code === 0
            ? `${output.value.stdout}\n${output.value.stderr}`
            : undefined;
        const version =
          outputVersion === undefined
            ? null
            : dialect.binary === "omp"
              ? parseOmpVersion(outputVersion)
              : parseGenericCliVersion(outputVersion);
        const broken =
          version === null
            ? `T3 Code could not determine the ${dialect.displayName} version. Update ${dialect.displayName} and try again.`
            : brokenVersionDetail({
                name: dialect.displayName,
                version,
                advisory: yield* compatibility(dialect.driverKind, version),
              });
        if (broken !== undefined) {
          return yield* new TextGenerationError({ operation, detail: broken });
        }
      }

      const resolvedLaunchArgs = resolvePiLaunchArgs(piSettings.launchArgs);
      if (!resolvedLaunchArgs.ok) {
        return yield* new TextGenerationError({
          operation,
          detail: resolvedLaunchArgs.message,
        });
      }
      const launch = buildPiRpcLaunch({
        launchArgs: resolvedLaunchArgs.args,
        environment,
        mcpSession: undefined,
        extensionPath: undefined,
        ephemeral: true,
        shortLived: true,
        disableExtensions: true,
        // Background naming/content helpers must never mutate the workspace.
        disableTools: true,
      });
      const connection = yield* makePiRpcConnection({
        command: piSettings.binaryPath || dialect.binary,
        args: launch.args,
        cwd,
        env: launch.env,
        dialect,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      if (modelSelection.model !== "default") {
        // Reject unusable custom slugs; silently using the provider's default would misreport the request.
        const inventory = yield* connection
          .request({ type: "get_available_models" })
          .pipe(Effect.orElseSucceed(() => undefined));
        const parsed = resolvePiModelSlug(modelSelection.model, piRecordField(inventory, "models"));
        if (parsed === null) {
          return yield* new TextGenerationError({
            operation,
            detail: `${dialect.displayName} model '${modelSelection.model}' must use provider/model format.`,
          });
        }
        yield* connection
          .request({ type: "set_model", provider: parsed.provider, modelId: parsed.modelId })
          .pipe(
            // Model discovery loads extensions that this background helper disables.
            Effect.mapError((error) =>
              error._tag === "PiRpcError" && error.operation === "set_model"
                ? new TextGenerationError({
                    operation,
                    detail:
                      `${dialect.displayName} rejected model '${modelSelection.model}': ${error.detail ?? "unknown error"}. ` +
                      `If the model comes from a ${dialect.displayName} extension or package, text generation cannot use it ` +
                      `because it runs ${dialect.binary} with --no-extensions. Pick a built-in ${dialect.displayName} model or one defined ` +
                      `in ${dialect.agentDir}/models.json.`,
                    cause: error,
                  })
                : error,
            ),
          );
      }

      if (thinking !== undefined && isPiThinkingLevel(thinking)) {
        // Pi rejects xhigh/max for models without a thinkingLevelMap entry; a stale saved
        // level falls back to Pi's default instead of failing the whole generation.
        yield* connection
          .request({ type: "set_thinking_level", level: thinking })
          .pipe(Effect.catchTags({ PiRpcError: () => Effect.void }));
      }

      yield* connection.request({ type: "prompt", message: prompt });
      // Provider failures (bad key, rate limit, 5xx) arrive on the assistant
      // `message_end`. Keep only the latest, since Pi can retry and still answer.
      let turnError: string | undefined;
      while (true) {
        const event = yield* Queue.take(connection.events);
        if (event["type"] === "agent_settled") break;
        const message = event["message"];
        if (event["type"] === "message_end" && piRecordString(message, "role") === "assistant") {
          turnError =
            piRecordString(message, "stopReason") === "error"
              ? providerTurnErrorDetail(
                  dialect.displayName,
                  piRecordString(message, "errorMessage"),
                )
              : undefined;
        }
      }
      if (turnError !== undefined) {
        return yield* new TextGenerationError({ operation, detail: turnError });
      }
      const data = yield* connection.request({ type: "get_last_assistant_text" });
      const text = piRecordString(data, "text")?.trim() ?? "";
      if (!text) {
        return yield* new TextGenerationError({
          operation,
          detail: `${dialect.displayName} returned empty output.`,
        });
      }
      return yield* TextGenerationOperations.decodeJsonReply(request, dialect.displayName, text);
    },
    (effect, request) => {
      const { operation } = request;
      return effect.pipe(
        Effect.timeoutOption(PI_TIMEOUT_MS),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new TextGenerationError({
                  operation,
                  detail: `${dialect.displayName} request timed out.`,
                }),
              ),
            onSome: (value) => Effect.succeed(value),
          }),
        ),
        Effect.mapError((cause) =>
          isTextGenerationError(cause)
            ? cause
            : new TextGenerationError({
                operation,
                detail: `${dialect.displayName} text generation failed.`,
                cause,
              }),
        ),
        Effect.scoped,
      );
    },
  );

  return TextGenerationOperations.fromRunner(
    dialect.binary === "omp" ? "OmpTextGeneration" : "PiTextGeneration",
    TextGenerationOperations.withoutInvestigation(dialect.displayName, runPiJson),
  );
});
