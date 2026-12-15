import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { parseOmpUsage } from "./ompUsage.ts";

const checkedAt = "2026-07-10T20:00:00.000Z";
const fetchedAt = Date.parse("2026-07-10T17:00:00.000Z");
const resetsAt = Date.parse("2026-07-10T22:00:00.000Z");
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const fiveHours = { id: "5h", label: "5 Hours", durationMs: 18_000_000, resetsAt };
const week = { id: "7d", label: "7 Days", durationMs: 604_800_000 };

function parse(reports: unknown[], accountsWithoutUsage: unknown[] = []) {
  return parseOmpUsage(encode({ reports, accountsWithoutUsage }), checkedAt);
}

describe("parseOmpUsage", () => {
  it("preserves account windows, provider fetch time and separate Codex meters", () => {
    const report = {
      provider: "openai-codex",
      fetchedAt,
      metadata: { planType: "plus", accountId: "workspace-one", email: "seat@example.test" },
      limits: [
        {
          id: "openai-codex:primary",
          label: "5 Hours",
          scope: { provider: "openai-codex", windowId: "5h", shared: true },
          window: fiveHours,
          amount: { unit: "percent", usedFraction: 0.125 },
        },
        {
          id: "openai-codex:secondary",
          label: "7 Days",
          scope: { provider: "openai-codex", windowId: "7d", shared: true },
          window: week,
          amount: { unit: "percent", used: 1 },
        },
        {
          id: "openai-codex:spark:primary",
          label: "5 Hours (Spark)",
          scope: { provider: "openai-codex", tier: "spark", windowId: "5h" },
          window: fiveHours,
          amount: { unit: "percent", remainingFraction: 0 },
        },
      ],
      raw: { opaque: "private-payload" },
      resetCredits: { availableCount: 1, nextCreditId: "private-credit" },
    };
    const [account] = parse([report]);
    expect(encode(account)).not.toMatch(/workspace-one|private-credit|private-payload/);
    expect(account).toMatchObject({
      driver: "codex",
      email: "seat@example.test",
      plan: "ChatGPT Plus Subscription",
    });
    expect(account?.usageLimits).toEqual({
      checkedAt: "2026-07-10T17:00:00.000Z",
      credentialFingerprint: account?.id,
      windows: [
        {
          id: "openai-codex:spark:primary",
          label: "5 Hours (Spark)",
          kind: "session",
          windowDurationMins: 300,
          usedPercent: 100,
          resetsAt: "2026-07-10T22:00:00.000Z",
        },
        {
          id: "primary",
          label: "Session",
          kind: "session",
          windowDurationMins: 300,
          usedPercent: 12.5,
          resetsAt: "2026-07-10T22:00:00.000Z",
        },
        {
          id: "secondary",
          label: "Weekly",
          kind: "weekly",
          windowDurationMins: 10_080,
          usedPercent: 1,
        },
      ],
    });
    // A Codex position is not a duration; some accounts report only a weekly primary.
    const [weeklyAccount] = parse([
      { ...report, limits: [{ ...report.limits[0], window: week, label: "7 Days" }] },
    ]);
    expect(weeklyAccount?.usageLimits.windows[0]).toMatchObject({
      id: "primary",
      kind: "weekly",
      label: "Weekly",
    });
  });

  it("keeps seats, workspaces and org-scoped subscriptions distinct across report reordering", () => {
    const reports = [
      { accountId: "workspace-A", email: "one@example.test" },
      { accountId: "workspace-A", email: "two@example.test" },
      { accountId: "workspace-B", email: "one@example.test" },
      { accountId: "workspace-A", email: "one@example.test", orgId: "other-org" },
    ].map((metadata) => ({ provider: "openai-codex", metadata, fetchedAt, limits: [] }));
    const rows = parse(reports);
    const ids = rows.map((row) => row.id);
    expect(new Set(ids).size).toBe(4);
    expect(rows.map((row) => row.usageLimits.credentialFingerprint)).toEqual(ids);
    expect(parse(reports.toReversed()).map((row) => row.id)).toEqual(ids.toReversed());
    expect(encode(ids)).not.toMatch(/workspace|example|other-org/);
  });

  it("maps Claude shared and scoped weekly quotas onto their own native window IDs", () => {
    const buckets = [
      ["5h", "Claude 5 Hour", fiveHours],
      ["7d", "Claude 7 Day", week],
      ["7d:fable", "Claude 7 Day (Fable)", week],
    ] as const;
    const limits = buckets.map(([slug, label, window]) => ({
      id: `anthropic:${slug}`,
      label,
      window,
      scope: { provider: "anthropic" },
      amount: { unit: "percent", used: 75 },
    }));
    const [account] = parse([
      { provider: "anthropic", metadata: { subscriptionPlan: "Max 20x" }, limits, fetchedAt },
    ]);
    expect(account?.driver).toBe("claudeAgent");
    expect(account?.plan).toBe("Max 20x");
    expect(account?.usageLimits.windows.map(({ id, kind }) => [id, kind])).toEqual([
      ["five_hour", "session"],
      ["seven_day", "weekly"],
      ["seven_day_fable", "weekly"],
    ]);
  });

  it("reads branded provider counters without guessing a cap or reporting a refill tick as a reset", () => {
    const report = {
      provider: "zyphra",
      metadata: { credentialId: 321 },
      fetchedAt,
      limits: [
        {
          id: "zyphra:credits",
          label: "Credits",
          scope: { provider: "zyphra" },
          amount: { unit: "credits", used: 5, limit: 20 },
        },
        {
          id: "zyphra:requests",
          label: "Requests",
          scope: { provider: "zyphra" },
          amount: { unit: "requests", remaining: 250, limit: 1000 },
          window: { id: "rolling", label: "Rolling", resetsAt, resetLabel: "regen" },
        },
        {
          id: "zyphra:balance",
          label: "Balance",
          scope: { provider: "zyphra" },
          amount: { unit: "usd", remaining: 12 },
        },
        {
          id: "zyphra:spend",
          label: "Spend",
          scope: { provider: "zyphra" },
          amount: { unit: "usd", used: 0, limit: 0 },
        },
      ],
    };
    const [account] = parse([report]);
    expect(account?.driver).toBe("zyphra");
    expect(account?.usageLimits.credentialFingerprint).toBeUndefined();
    expect(account?.usageLimits.windows).toEqual([
      { id: "zyphra:credits", label: "Credits", kind: "other", usedPercent: 25 },
      { id: "zyphra:requests", label: "Requests (Rolling)", kind: "other", usedPercent: 75 },
    ]);
    const [unchanged] = parse([{ ...report, fetchedAt: resetsAt, limits: [] }]);
    expect(unchanged?.id).toEqual(account?.id);
    expect(unchanged?.usageLimits.unavailable).toBeDefined();
  });

  it("keeps unreported OAuth and unnamed API-key accounts; excludes disabled credentials", () => {
    const email = "unreported@example.test";
    const snapshot = encode({
      reports: [],
      accountsWithoutUsage: [
        {
          type: "oauth",
          provider: "anthropic",
          email,
          accountId: "private-id",
          orgId: "private-org",
        },
        { type: "oauth", provider: "openai-codex", email },
        { type: "api_key", provider: "zyphra" },
        { type: "api_key", provider: "zyphra" },
      ],
      disabledCredentials: [
        { type: "oauth", provider: "anthropic", email: "disabled@example.test" },
      ],
    });
    const accounts = parseOmpUsage(snapshot, checkedAt);
    expect(accounts.map((row) => row.driver)).toEqual(["claudeAgent", "codex", "zyphra", "zyphra"]);
    expect(new Set(accounts.map((row) => row.id)).size).toBe(4);
    expect(accounts[0]?.email).toBe(email);
    expect(accounts[1]?.usageLimits.credentialFingerprint).toBeUndefined();
    for (const row of accounts) {
      expect(row.usageLimits).toMatchObject({
        checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed" },
      });
    }
    expect(encode(accounts)).not.toMatch(/private-id|private-org|disabled@example/);
  });

  it("retains a known account alongside an unrepresentable custom driver", () => {
    const reports = ["custom.provider", "anthropic"].map((provider) => ({
      provider,
      metadata: { email: "test@example.test" },
      limits: [],
    }));
    expect(parseOmpUsage(encode({ reports }), checkedAt).map((row) => row.driver)).toEqual([
      "claudeAgent",
    ]);
  });

  it("rejects invalid stdout and wrong top-level shapes without echoing CLI output", () => {
    for (const stdout of [
      "private input is not JSON",
      "null",
      "[]",
      "{}",
      '{"reports":{},"accountsWithoutUsage":[]}',
    ]) {
      expect(() => parseOmpUsage(stdout, checkedAt)).toThrow("Invalid OMP usage report.");
    }
    expect(parse([], [])).toEqual([]);
  });
});
