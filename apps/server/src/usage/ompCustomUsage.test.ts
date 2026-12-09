import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, type ServerProviderModel } from "@t3tools/contracts";

import { withOmpCustomUsage } from "./ompCustomUsage.ts";

const checkedAt = "2026-01-05T09:00:00.000Z";
const model: ServerProviderModel = {
  slug: "zyphra/sample",
  name: "Zyphra sample",
  isCustom: false,
  capabilities: null,
};

describe("OMP custom billing providers", () => {
  it("does not infer a Zyphra Cloud account from a name, slug, or routed model", () => {
    assert.deepStrictEqual(
      withOmpCustomUsage([], [model, { ...model, subProvider: "openrouter" }], checkedAt),
      [],
    );
  });

  it("reports one unavailable account with the billing link, not one account per model", () => {
    const models = [
      { ...model, subProvider: "zyphra" },
      { ...model, subProvider: "zyphra", slug: "zyphra/second", name: "Second" },
    ];
    assert.deepStrictEqual(withOmpCustomUsage([], models, checkedAt), [
      {
        id: "zyphra",
        driver: ProviderDriverKind.make("zyphra"),
        usageLimits: {
          checkedAt,
          windows: [],
          unavailable: {
            reason: "unsupported",
            message:
              "OMP does not report Zyphra Cloud quota. Check Billing for your credit balance.",
          },
          externalUsage: { label: "Zyphra Cloud Billing", url: "https://cloud.zyphra.com/billing" },
        },
      },
    ]);
  });

  it("keeps reported Zyphra accounts instead of adding a catalog duplicate", () => {
    const models = [{ ...model, subProvider: "zyphra" }];
    const accounts = ["first", "second"].map((id) => ({
      id,
      driver: ProviderDriverKind.make("zyphra"),
      usageLimits: { checkedAt, windows: [] },
    }));
    assert.deepStrictEqual(
      withOmpCustomUsage(accounts, models, checkedAt).map(({ id, usageLimits }) => [
        id,
        usageLimits.externalUsage?.label,
      ]),
      [
        ["first", "Zyphra Cloud Billing"],
        ["second", "Zyphra Cloud Billing"],
      ],
    );
  });
});
