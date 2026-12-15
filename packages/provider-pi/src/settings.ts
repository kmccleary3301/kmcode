// Shared with the client settings form; keep schema code browser-safe.
import {
  CustomModelSetting,
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const makePiFamilySettings = (binary: "pi" | "omp", displayName: string) =>
  makeProviderSettingsSchema(
    {
      enabled: Schema.Boolean.pipe(
        Schema.withDecodingDefault(Effect.succeed(false)),
        Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
      ),
      binaryPath: makeBinaryPathSetting(binary).pipe(
        Schema.annotateKey({
          title: "Binary path",
          description: `Path to the ${displayName} coding agent binary.`,
          providerSettingsForm: { placeholder: binary, clearWhenEmpty: "omit" },
        }),
      ),
      launchArgs: Schema.String.pipe(
        Schema.withDecodingDefault(Effect.succeed("")),
        Schema.annotateKey({
          title: "Launch arguments",
          description: `Additional CLI arguments passed to ${binary} --mode rpc on session start.`,
          providerSettingsForm: { clearWhenEmpty: "omit" },
        }),
      ),
      customModels: Schema.Array(CustomModelSetting).pipe(
        Schema.withDecodingDefault(Effect.succeed([])),
        Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
      ),
    },
    {
      order: ["binaryPath", "launchArgs"],
    },
  );

export const PiSettings = makePiFamilySettings("pi", "Pi");
export type PiSettings = typeof PiSettings.Type;

export const OmpSettings = makePiFamilySettings("omp", "Oh My Pi");
export type OmpSettings = typeof OmpSettings.Type;
