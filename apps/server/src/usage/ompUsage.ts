import { sha256 } from "@noble/hashes/sha2";
import {
  isProviderDriverKind,
  UsageLimitSourceError,
  type ServerProviderUsageWindow,
  type UsageLimitSourceAccount,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { codexPlanLabel } from "../provider/CodexProvider.ts";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

const utf8 = new TextEncoder();

// Allowlist only the usage fields Code publishes. In particular, never propagate
// native raw payloads, arbitrary metadata, disabled credentials or reset offers.
const text = Schema.optionalKey(Schema.NullOr(Schema.String));
const number = Schema.optionalKey(Schema.NullOr(Schema.Finite));
const identity = { email: text, accountId: text, projectId: text, orgId: text };
const Metadata = Schema.Struct({
  ...identity,
  credentialId: number,
  subscriptionPlan: text,
  planType: text,
  plan: Schema.optionalKey(Schema.Unknown),
});
const Amount = Schema.Struct({
  unit: Schema.String,
  usedFraction: number,
  remainingFraction: number,
  used: number,
  remaining: number,
  limit: number,
});
const Limit = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  scope: Schema.Struct({ ...identity, windowId: text }),
  window: Schema.optionalKey(
    Schema.Struct({
      id: text,
      label: text,
      durationMs: number,
      resetsAt: number,
      resetLabel: text,
    }),
  ),
  amount: Amount,
});
const decodeUsage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      reports: Schema.Array(
        Schema.Struct({
          provider: Schema.String,
          metadata: Schema.optionalKey(Metadata),
          fetchedAt: number,
          limits: Schema.Array(Limit),
        }),
      ),
      accountsWithoutUsage: Schema.optionalKey(
        Schema.Array(Schema.Struct({ ...identity, provider: Schema.String })),
      ),
    }),
  ),
);

function isoMillis(value: number | null | undefined): string | undefined {
  if (value == null || value <= 0) return undefined;
  return Option.getOrUndefined(Option.map(DateTime.make(value), DateTime.formatIso));
}

function usedPercent(amount: typeof Amount.Type): number | undefined {
  const { usedFraction, used, limit, unit, remainingFraction, remaining } = amount;
  if (usedFraction != null) return clampPercent(usedFraction * 100);
  if (used != null && limit != null && limit > 0) return clampPercent((used / limit) * 100);
  if (used != null && unit === "percent") return clampPercent(used);
  if (remainingFraction != null) return clampPercent((1 - remainingFraction) * 100);
  if (remaining != null && limit != null && limit > 0) {
    return clampPercent((1 - remaining / limit) * 100);
  }
  if (remaining != null && unit === "percent") return clampPercent(100 - remaining);
  return undefined;
}

function toWindow(
  provider: string,
  limit: typeof Limit.Type,
): ServerProviderUsageWindow | undefined {
  const used = usedPercent(limit.amount);
  if (used === undefined || !limit.id.trim()) return undefined;
  const nativeWindow = limit.window;
  const mins = (nativeWindow?.durationMs ?? 0) / 60_000;
  const windowId = nativeWindow?.id ?? limit.scope.windowId;
  let kind: ServerProviderUsageWindow["kind"] = "other";
  if (mins === 300 || windowId === "5h") kind = "session";
  else if (mins === 10_080 || windowId === "7d" || windowId === "weekly") kind = "weekly";
  else if ((mins >= 28 * 1440 && mins <= 31 * 1440) || windowId === "monthly") kind = "monthly";
  // A rolling refill tick is not a full quota reset.
  const resetsAt =
    !nativeWindow?.resetLabel || nativeWindow.resetLabel === "resets"
      ? isoMillis(nativeWindow?.resetsAt)
      : undefined;
  let id = limit.id.trim();
  let label = limit.label.trim() || id;
  const windowLabel = nativeWindow?.label?.trim();
  if (windowLabel && !label.toLowerCase().includes(windowLabel.toLowerCase())) {
    label += ` (${windowLabel})`;
  }
  // Match native account-wide IDs, not just durations: Spark and model-scoped
  // weekly quotas can have the very same clock as the account-wide allowance.
  if (
    provider === "openai-codex" &&
    (id === "openai-codex:primary" || id === "openai-codex:secondary")
  ) {
    id = id.slice("openai-codex:".length);
    if (kind !== "other") {
      label = kind === "session" ? "Session" : kind === "weekly" ? "Weekly" : "Monthly";
    }
  } else if (provider === "anthropic") {
    if (id === "anthropic:5h") {
      id = "five_hour";
      label = "Session";
    } else if (id === "anthropic:7d") {
      id = "seven_day";
      label = "Weekly";
    } else if (id.startsWith("anthropic:7d:")) {
      id = `seven_day_${id
        .slice("anthropic:7d:".length)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")}`;
    }
  }
  return {
    id,
    label,
    kind,
    usedPercent: used,
    ...(Number.isSafeInteger(mins) && mins > 0 ? { windowDurationMins: mins } : {}),
    ...(resetsAt ? { resetsAt } : {}),
  };
}

/** Project one native `omp usage --json --no-extensions` snapshot, not its pooled capacity summary. */
export function parseOmpUsage(
  stdout: string,
  checkedAt: string,
): readonly UsageLimitSourceAccount[] {
  const decoded = decodeUsage(stdout);
  if (Option.isNone(decoded))
    throw new UsageLimitSourceError({ detail: "Invalid OMP usage report." });
  const accounts: UsageLimitSourceAccount[] = [];
  const occurrences = new Map<string, number>();
  function add(
    provider: string,
    metadata: typeof Metadata.Type,
    limits: readonly (typeof Limit.Type)[],
    timestamp: string,
  ) {
    const driver =
      provider === "openai-codex" ? "codex" : provider === "anthropic" ? "claudeAgent" : provider;
    // A custom provider name outside Code's driver-slug format must not
    // discard the rest of the profile's quota report.
    if (!isProviderDriverKind(driver)) return;
    const email = metadata.email?.trim();
    const scoped = (key: "accountId" | "orgId" | "projectId") => {
      const fromMetadata = metadata[key]?.trim();
      if (fromMetadata) return fromMetadata;
      let value: string | undefined;
      for (const { scope } of limits) {
        const candidate = scope[key]?.trim();
        if (!candidate) continue;
        if (value && value !== candidate) return undefined;
        value = candidate;
      }
      return value;
    };
    const accountId = scoped("accountId");
    const org = scoped("orgId");
    const project = scoped("projectId");
    const upstream = Boolean(accountId || email || org || project);
    // Members of one Codex Team workspace can share an accountId, and one
    // email can have several subscriptions. Neither identifier alone suffices.
    const key = upstream
      ? [provider, accountId, email?.toLowerCase(), org, project]
      : [provider, metadata.credentialId];
    const hash = Hex.encode(sha256(utf8.encode(JSON.stringify(key))).subarray(0, 10));
    const base = `${upstream ? "account" : "local"}-${hash}`;
    // API-key-only rows can have no identity at all. Retain each row rather
    // than silently coalescing accounts; their only discriminator is ordinal.
    const ordinal = (occurrences.get(base) ?? 0) + 1;
    occurrences.set(base, ordinal);
    const id = ordinal === 1 ? base : `${base}-${ordinal}`;
    const planType = metadata.planType?.trim();
    const plan =
      metadata.subscriptionPlan?.trim() ||
      (driver === "codex" && codexPlanLabel(planType)) ||
      planType ||
      (typeof metadata.plan === "string" ? metadata.plan.trim() : undefined);
    const windows: ServerProviderUsageWindow[] = [];
    for (const limit of limits) {
      const window = toWindow(provider, limit);
      if (window) windows.push(window);
    }
    const usageLimits =
      windows.length > 0
        ? makeUsageLimits({ checkedAt: timestamp, windows })
        : makeUnavailableUsageLimits({
            checkedAt: timestamp,
            reason: "probeFailed",
            message: "OMP did not report quota usage for this account.",
          });
    // Only provider-issued identities travel across OMP installations. Email
    // matching is handled by the client; local database IDs aren't portable.
    const durable = org || project || (accountId && !accountId.includes("@"));
    accounts.push({
      id,
      driver,
      ...(email ? { email } : {}),
      ...(plan ? { plan } : {}),
      usageLimits: durable ? { ...usageLimits, credentialFingerprint: base } : usageLimits,
    });
  }
  for (const report of decoded.value.reports) {
    add(
      report.provider,
      report.metadata ?? {},
      report.limits,
      isoMillis(report.fetchedAt) ?? checkedAt,
    );
  }
  for (const account of decoded.value.accountsWithoutUsage ?? []) {
    add(account.provider, account, [], checkedAt);
  }
  return accounts;
}
