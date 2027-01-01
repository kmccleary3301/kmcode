import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { LinkSpendRequest, StripeLinkSdkClient } from "@kmcode/cua-core/payments";
import { describe, expect, it } from "@effect/vitest";
import {
  SecretProviderId,
  SecretProviderKind,
  StripeLinkSecretProviderConfig,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

import * as StripeLinkSecretProvider from "./StripeLinkSecretProvider.ts";
import {
  BUILT_IN_SECRET_PROVIDER_DRIVER_LIST,
  secretProviderDefinitions,
} from "./secretProviderDefinitions.ts";

const baseLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const LONG_CONTEXT =
  "Purchase 1x Acme Cloud Starter monthly subscription on checkout.stripe.com for $25.00 USD with zero extra buffer.";

function makeMockSdkClient(options: {
  readonly retrieveImpl: (
    id: string,
    opts?: { readonly include?: ReadonlyArray<"card" | "link_pay_token"> | undefined },
  ) => Promise<LinkSpendRequest & { readonly shared_payment_token?: string | undefined }>;
  readonly createImpl?: StripeLinkSdkClient["spendRequests"]["create"];
}): {
  readonly client: StripeLinkSdkClient;
  readonly retrieveSpy: ReturnType<typeof vi.fn>;
  readonly createSpy: ReturnType<typeof vi.fn>;
} {
  const retrieveSpy = vi.fn(options.retrieveImpl);
  const createSpy = vi.fn(
    options.createImpl ??
      (async () => ({
        id: "lsrq_created_0001",
        status: "pending_approval" as const,
        approval_url: "https://app.link.com/activity/approve/lsrq_created_0001",
      })),
  );
  return {
    client: {
      spendRequests: {
        create: createSpy,
        retrieve: retrieveSpy,
      },
    },
    retrieveSpy,
    createSpy,
  };
}

describe("StripeLinkSecretProvider", () => {
  it("validates references, config schema, and registration without disturbing 1Password or Keychain Vault", () => {
    expect(secretProviderDefinitions.find("one_password")).toBeDefined();
    expect(secretProviderDefinitions.find("keychain")).toBeDefined();
    expect(secretProviderDefinitions.find("stripe_link")).toBeDefined();
    expect(BUILT_IN_SECRET_PROVIDER_DRIVER_LIST.map((d) => d.kind)).toEqual([
      SecretProviderKind.make("one_password"),
      SecretProviderKind.make("keychain"),
      SecretProviderKind.make("stripe_link"),
    ]);

    // Valid references for all 6 supported fields.
    for (const field of [
      "card_number",
      "exp_month",
      "exp_year",
      "cvc",
      "link_pay_token",
      "shared_payment_token",
    ] as const) {
      const ref = StripeLinkSecretProvider.formatStripeLinkReference("lsrq_test_9876", field);
      expect(StripeLinkSecretProvider.definition.isReference(ref)).toBe(true);
      expect(StripeLinkSecretProvider.parseStripeLinkReference(ref)).toEqual({
        spendRequestId: "lsrq_test_9876",
        field,
      });
    }

    // Invalid references are rejected.
    for (const badRef of [
      "",
      "op://Vault/Item/password",
      "keychain://corp-card/cvc",
      "link://spend-request/lsrq_test_9876/password",
      "link://spend-request/bad_id/card_number",
      "link://spend-request/../card_number",
      "link://spend-request/lsrq_test_9876",
      `link://spend-request/lsrq_${"a".repeat(300)}/card_number`,
    ]) {
      expect(StripeLinkSecretProvider.definition.isReference(badRef)).toBe(false);
    }

    // Config schema validation.
    const isConfig = Schema.is(StripeLinkSecretProviderConfig);
    expect(isConfig({})).toBe(true);
    expect(isConfig({ strictZeroBuffer: true, testMode: true, profileName: "personal" })).toBe(
      true,
    );
    expect(isConfig({ strictZeroBuffer: "yes" })).toBe(false);
    expect(isConfig({ clientId: "--help" })).toBe(false);
  });

  it.effect(
    "resolves approved single-use card & token credentials in-process, honors strictZeroBuffer, and invalidates caches immediately",
    () =>
      Effect.gen(function* () {
        const invalidatedBatches: Array<ReadonlyArray<string>> = [];
        let approvedReads = 0;

        const { client, retrieveSpy } = makeMockSdkClient({
          retrieveImpl: async (id) => {
            approvedReads += 1;
            if (id === "lsrq_approved_card") {
              return {
                id,
                status: "approved",
                buffer_amount: 0,
                merchant_url: "https://checkout.stripe.com/pay/cs_test",
                card: {
                  id: "card_1",
                  brand: "visa",
                  number: "4242424242424242",
                  cvc: "847",
                  exp_month: 4,
                  exp_year: 2029,
                },
              };
            }
            if (id === "lsrq_nonzero_buffer") {
              return {
                id,
                status: "approved",
                buffer_amount: 500,
                buffer_source: "automatic",
                merchant_url: "https://checkout.stripe.com/pay/cs_test",
                card: {
                  id: "card_2",
                  brand: "visa",
                  number: "4000000000000002",
                  cvc: "321",
                  exp_month: 11,
                  exp_year: 2028,
                },
              };
            }
            if (id === "lsrq_link_token") {
              return {
                id,
                status: "approved",
                buffer_amount: 0,
                merchant_url: "https://checkout.stripe.com/pay/cs_test",
                link_pay_token: "lpt_test_single_use_9999",
              };
            }
            return {
              id,
              status: "approved",
              buffer_amount: 0,
              merchant_url: "https://checkout.stripe.com/pay/cs_test",
              shared_payment_token: "spt_test_single_use_8888",
            };
          },
        });

        const providerId = SecretProviderId.make("stripe-link-strict");
        const resolverLayer = SecretResolver.layer({
          drivers: [
            StripeLinkSecretProvider.makeStripeLinkSecretProviderDriver({
              client,
              onInvalidateCache: (keys) => {
                invalidatedBatches.push(keys);
              },
            }),
          ],
          secretProviders: Effect.succeed({
            [providerId]: {
              kind: StripeLinkSecretProvider.STRIPE_LINK_PROVIDER_KIND,
              label: "Stripe Link",
              config: { strictZeroBuffer: true },
            },
          }),
        }).pipe(Layer.provide(baseLayer));

        const resolved = yield* Effect.gen(function* () {
          const resolver = yield* SecretResolver.SecretResolver;
          const refs = [
            {
              provider: providerId,
              reference: "link://spend-request/lsrq_approved_card/card_number",
            },
            {
              provider: providerId,
              reference: "link://spend-request/lsrq_approved_card/exp_month",
            },
            { provider: providerId, reference: "link://spend-request/lsrq_approved_card/exp_year" },
            { provider: providerId, reference: "link://spend-request/lsrq_approved_card/cvc" },
            {
              provider: providerId,
              reference: "link://spend-request/lsrq_link_token/link_pay_token",
            },
            {
              provider: providerId,
              reference: "link://spend-request/lsrq_spt_token/shared_payment_token",
            },
            {
              provider: providerId,
              reference: "link://spend-request/lsrq_nonzero_buffer/card_number",
            },
          ] as const;
          const values = yield* resolver.read(refs);
          yield* resolver.invalidate(refs);
          return values;
        }).pipe(Effect.provide(resolverLayer));

        expect(resolved).toEqual([
          "4242424242424242",
          "04",
          "2029",
          "847",
          "lpt_test_single_use_9999",
          "spt_test_single_use_8888",
          // Rejected because strictZeroBuffer=true and buffer_amount=500.
          undefined,
        ]);

        // All 4 card fields of lsrq_approved_card were batched into a single SDK retrieve.
        expect(approvedReads).toBe(4);
        expect(retrieveSpy).toHaveBeenCalledTimes(4);

        // Immediate cache invalidation fired for every spend request group (including the rejected nonzero-buffer one).
        expect(invalidatedBatches).toHaveLength(4);
        expect(invalidatedBatches[0]).toContain(
          "link://spend-request/lsrq_approved_card/card_number",
        );
        expect(invalidatedBatches[0]).toContain("link://spend-request/lsrq_approved_card/cvc");
        expect(invalidatedBatches[0]).toContain(
          "link://spend-request/lsrq_approved_card/card.number",
        );
        expect(invalidatedBatches[1]).toContain(
          "link://spend-request/lsrq_link_token/link_pay_token",
        );
        expect(invalidatedBatches[2]).toContain(
          "link://spend-request/lsrq_spt_token/shared_payment_token",
        );
      }).pipe(Effect.provide(baseLayer)),
  );

  it.effect("rejects denied and ambiguous submitted spend requests without auto-retrying", () =>
    Effect.gen(function* () {
      const invalidated: Array<ReadonlyArray<string>> = [];
      const { client, retrieveSpy } = makeMockSdkClient({
        retrieveImpl: async (id) => {
          if (id === "lsrq_denied_001") {
            return { id, status: "denied" };
          }
          return { id, status: "submitted" };
        },
      });

      const service = StripeLinkSecretProvider.makeStripeLinkSecretProvider({
        client,
        strictZeroBuffer: true,
        onInvalidateCache: (keys) => {
          invalidated.push(keys);
        },
      });

      const deniedOutcome = yield* service.resolveReference(
        "link://spend-request/lsrq_denied_001/card_number",
      );
      expect(deniedOutcome.status).toBe("refused");
      if (deniedOutcome.status === "refused") {
        expect(deniedOutcome.refusalCode).toBe("payment_denied");
        expect(deniedOutcome.retryable).toBe(false);
      }

      const submittedOutcome = yield* service.resolveReference(
        "link://spend-request/lsrq_submitted_001/card_number",
      );
      expect(submittedOutcome.status).toBe("unknown");
      if (submittedOutcome.status === "unknown") {
        expect(submittedOutcome.reason).toBe("payment_outcome_ambiguous");
        expect(submittedOutcome.prohibitAutoRetry).toBe(true);
      }

      // Exactly one retrieve per request — ZERO auto-retry on `denied` or `submitted`.
      expect(retrieveSpy).toHaveBeenCalledTimes(2);
      expect(invalidated).toHaveLength(2);

      // SecretResolver driver maps both `denied` and `submitted` to `undefined` (unreadable) with zero retry.
      const providerId = SecretProviderId.make("stripe-link-status");
      const resolverLayer = SecretResolver.layer({
        drivers: [StripeLinkSecretProvider.makeStripeLinkSecretProviderDriver({ client })],
        secretProviders: Effect.succeed({
          [providerId]: {
            kind: StripeLinkSecretProvider.STRIPE_LINK_PROVIDER_KIND,
            label: "Stripe Link",
            config: {},
          },
        }),
      }).pipe(Layer.provide(baseLayer));

      const driverValues = yield* Effect.gen(function* () {
        const resolver = yield* SecretResolver.SecretResolver;
        return yield* resolver.read([
          { provider: providerId, reference: "link://spend-request/lsrq_denied_001/card_number" },
          {
            provider: providerId,
            reference: "link://spend-request/lsrq_submitted_001/card_number",
          },
        ]);
      }).pipe(Effect.provide(resolverLayer));

      expect(driverValues).toEqual([undefined, undefined]);
      // Only 2 more retrieve calls (1 per distinct spend request, never retried).
      expect(retrieveSpy).toHaveBeenCalledTimes(4);
    }).pipe(Effect.provide(baseLayer)),
  );

  it.effect(
    "enforces the Stripe Link blocked-origin guard on spend request creation and credential resolution",
    () =>
      Effect.gen(function* () {
        const invalidated: Array<ReadonlyArray<string>> = [];
        const { client, createSpy } = makeMockSdkClient({
          retrieveImpl: async (id) => ({
            id,
            status: "approved",
            buffer_amount: 0,
            merchant_url: "https://app.link.com/activity/approve/lsrq_blocked_001",
            card: {
              id: "card_blocked",
              brand: "visa",
              number: "4242424242424242",
              cvc: "999",
              exp_month: 12,
              exp_year: 2029,
            },
          }),
        });

        const service = StripeLinkSecretProvider.makeStripeLinkSecretProvider({
          client,
          onInvalidateCache: (keys) => {
            invalidated.push(keys);
          },
        });

        // Creating a spend request targeting a blocked Link approval origin is refused before SDK call.
        const blockedCreate = yield* service.createSpendRequest({
          amount: 2500,
          currency: "usd",
          context: LONG_CONTEXT,
          merchantUrl: "https://app.link.com/activity/approve/123",
        });
        expect(blockedCreate.status).toBe("refused");
        if (blockedCreate.status === "refused") {
          expect(blockedCreate.refusalCode).toBe("blocked_origin");
        }
        expect(createSpy).not.toHaveBeenCalled();

        // Resolving credentials for a spend request whose merchant_url is a blocked Link origin is refused.
        const blockedResolve = yield* service.resolveReference(
          "link://spend-request/lsrq_blocked_001/card_number",
        );
        expect(blockedResolve.status).toBe("refused");
        if (blockedResolve.status === "refused") {
          expect(blockedResolve.refusalCode).toBe("blocked_origin");
        }
        expect(invalidated).toHaveLength(1);

        // And through SecretResolver driver, blocked origin resolves to `undefined` (never leaks PAN).
        const providerId = SecretProviderId.make("stripe-link-blocked");
        const resolverLayer = SecretResolver.layer({
          drivers: [StripeLinkSecretProvider.makeStripeLinkSecretProviderDriver({ client })],
          secretProviders: Effect.succeed({
            [providerId]: {
              kind: StripeLinkSecretProvider.STRIPE_LINK_PROVIDER_KIND,
              label: "Stripe Link",
              config: {},
            },
          }),
        }).pipe(Layer.provide(baseLayer));

        const values = yield* Effect.gen(function* () {
          const resolver = yield* SecretResolver.SecretResolver;
          return yield* resolver.read([
            {
              provider: providerId,
              reference: "link://spend-request/lsrq_blocked_001/card_number",
            },
          ]);
        }).pipe(Effect.provide(resolverLayer));

        expect(values).toEqual([undefined]);
      }).pipe(Effect.provide(baseLayer)),
  );
});
