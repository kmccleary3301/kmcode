import * as Effect from "effect/Effect";
import * as JsonSchema from "effect/JsonSchema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";

type OutputSchema = Readonly<Record<string, Schema.Json>>;

// JSON Schema compilation is service-free; the generic Schema.Top type loses that fact.
const compile = (schema: OutputSchema) =>
  Result.try(
    () =>
      SchemaRepresentation.fromJsonSchemaDocument(
        JsonSchema.fromSchemaDraft2020_12(schema),
      ) as Schema.Codec<unknown>,
  );

const MAX_SCHEMA_CHARS = 32_000;

/** Whether a message is a provider command rather than work that can return data. */
export const isProviderCommand = (message: {
  readonly text: string;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
}): boolean =>
  (message.attachments?.length ?? 0) === 0 &&
  (["/compact", "/logout"].includes(message.text.trim().toLowerCase()) ||
    /^\/goal(?:\s|$)/u.test(message.text.trim()));

/** Why a message cannot be asked for a result under this schema, or null when it can. */
export const outputRequestProblem = (
  schema: OutputSchema,
  message: { readonly text: string; readonly attachments?: ReadonlyArray<unknown> | undefined },
): string | null => {
  if (isProviderCommand(message)) {
    return "A command cannot be asked for a result. Ask for it in a message.";
  }
  if (JSON.stringify(schema).length > MAX_SCHEMA_CHARS) {
    return `The output schema is larger than ${MAX_SCHEMA_CHARS} characters.`;
  }
  return Result.isFailure(compile(schema))
    ? "The output schema is not a usable JSON Schema."
    : null;
};

/** Appended to the turn prompt so the agent can return structured data to its caller. */
export const outputInstructions = (schema: OutputSchema): string =>
  [
    "A program reads the result of this turn, not a person.",
    "When the work is done, call the `t3_submit_output` tool once with `json` set to JSON text matching this JSON Schema:",
    JSON.stringify(schema),
    "If you could not finish, still submit, with the fields that say so. A rejected submission names what did not fit: correct it and submit again.",
  ].join("\n");

/** Why a submission was turned down. The agent's own invalid value stays in `cause`. */
export interface OutputRejection {
  readonly problem: string;
  readonly cause?: unknown;
}

/** Adds a bounded, well-formed validation explanation for the agent that submitted the value. */
export const rejectionText = (rejection: OutputRejection): string => {
  if (!(rejection.cause instanceof Error)) return rejection.problem;
  const { message } = rejection.cause;
  const limit = 2_000;
  const splitsSurrogatePair =
    message.length > limit &&
    message.charCodeAt(limit - 1) >= 0xd800 &&
    message.charCodeAt(limit - 1) <= 0xdbff &&
    message.charCodeAt(limit) >= 0xdc00 &&
    message.charCodeAt(limit) <= 0xdfff;
  return `${rejection.problem}\n${message.slice(0, splitsSurrogatePair ? limit - 1 : limit)}`;
};

/** Validates a submitted JSON value and preserves the submitted value on success. */
export const checkOutput = Effect.fn("runOutput.checkOutput")(function* (
  schema: OutputSchema,
  json: string,
) {
  const parsed = Result.try(() => JSON.parse(json));
  if (Result.isFailure(parsed)) {
    return Result.fail<OutputRejection>({ problem: "`json` is not valid JSON text." });
  }
  const value = yield* Schema.decodeUnknownEffect(Schema.Json)(parsed.success).pipe(Effect.result);
  if (Result.isFailure(value)) {
    return Result.fail<OutputRejection>({ problem: "`json` is not valid JSON text." });
  }
  const compiled = compile(schema);
  if (Result.isFailure(compiled)) {
    return Result.fail<OutputRejection>({
      problem: "The output schema is not a usable JSON Schema.",
    });
  }
  const decoded = yield* Schema.decodeEffect(compiled.success)(value.success, {
    errors: "all",
    onExcessProperty: "error",
  }).pipe(Effect.result);
  return Result.isFailure(decoded)
    ? Result.fail<OutputRejection>({
        problem: "The result does not match the schema.",
        cause: decoded.failure,
      })
    : Result.succeed(value.success);
});
