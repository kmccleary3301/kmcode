import { CustomModelSetting } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const GrokSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  binaryPath: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("grok"))),
  customModels: Schema.Array(CustomModelSetting).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type GrokSettings = typeof GrokSettings.Type;
