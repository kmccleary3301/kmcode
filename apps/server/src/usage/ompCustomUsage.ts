import {
  ProviderDriverKind,
  type ServerProviderModel,
  type UsageLimitSourceAccount,
} from "@t3tools/contracts";

const ZYPHRA = ProviderDriverKind.make("zyphra");
const billing: Pick<UsageLimitSourceAccount["usageLimits"], "unavailable" | "externalUsage"> = {
  unavailable: {
    reason: "unsupported",
    message: "OMP does not report Zyphra Cloud quota. Check Billing for your credit balance.",
  },
  externalUsage: { label: "Zyphra Cloud Billing", url: "https://cloud.zyphra.com/billing" },
};

/**
 * OMP's model catalog identifies the billing provider, not its credentials.
 * A routed Zyphra model on a different provider does not identify a Zyphra
 * Cloud account, and multiple direct models do not identify multiple accounts.
 */
export function withOmpCustomUsage(
  accounts: readonly UsageLimitSourceAccount[],
  models: readonly ServerProviderModel[],
  checkedAt: string,
): readonly UsageLimitSourceAccount[] {
  if (accounts.some((account) => account.driver === ZYPHRA)) {
    return accounts.map((account) =>
      account.driver === ZYPHRA && account.usageLimits.windows.length === 0
        ? { ...account, usageLimits: { ...account.usageLimits, ...billing } }
        : account,
    );
  }
  if (!models.some((model) => model.subProvider === ZYPHRA)) return accounts;
  return [
    ...accounts,
    { id: "zyphra", driver: ZYPHRA, usageLimits: { checkedAt, windows: [], ...billing } },
  ];
}
