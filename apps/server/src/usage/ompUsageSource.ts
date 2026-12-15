import {
  UsageLimitSourceError,
  UsageLimitSourceId,
  type ServerProvider,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts";
import type { OmpSettings } from "@t3tools/provider-pi/settings";
import { parseCliArgs } from "@t3tools/shared/cliArgs";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ProcessRunner from "../processRunner.ts";
import { withOmpCustomUsage } from "./ompCustomUsage.ts";
import { parseOmpUsage } from "./ompUsage.ts";

export const readOmpUsageSource = Effect.fn("OmpUsage.readSource")(function* (
  provider: ServerProvider,
  config: OmpSettings,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Effect.fn.Return<UsageLimitSourceSnapshot | undefined, never, ProcessRunner.ProcessRunner> {
  if (!provider.enabled || !provider.installed) return undefined;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const source = {
    id: UsageLimitSourceId.make(`omp:${provider.instanceId}`),
    kind: "omp",
    instanceId: provider.instanceId,
    label: provider.displayName || "Oh My Pi",
    checkedAt,
  } satisfies Pick<UsageLimitSourceSnapshot, "id" | "kind" | "instanceId" | "label" | "checkedAt">;
  const processes = yield* ProcessRunner.ProcessRunner;
  // Use the instance's profile without replaying session flags, extensions or prompts.
  const profile = parseCliArgs(config.launchArgs).flags.profile;
  const output = yield* processes
    .run({
      command: config.binaryPath || "omp",
      args: ["usage", "--json", "--no-extensions"],
      cwd,
      env: profile ? { ...env, OMP_PROFILE: profile } : env,
      timeout: "20 seconds",
      maxOutputBytes: 4 * 1024 * 1024,
    })
    .pipe(Effect.result);
  const parsed =
    output._tag === "Success" && output.success.code === 0
      ? yield* Effect.try({
          try: () => parseOmpUsage(output.success.stdout, checkedAt),
          catch: () => new UsageLimitSourceError({ detail: "Invalid OMP usage report." }),
        }).pipe(Effect.result)
      : undefined;
  const accounts = withOmpCustomUsage(
    parsed?._tag === "Success" ? parsed.success : [],
    provider.models,
    checkedAt,
  );
  if (!parsed || parsed._tag === "Failure") {
    return {
      ...source,
      accounts,
      error: parsed
        ? "Oh My Pi returned an unreadable usage report."
        : "Could not read account limits from Oh My Pi.",
    };
  }
  return accounts.length > 0 ? { ...source, accounts } : undefined;
});
