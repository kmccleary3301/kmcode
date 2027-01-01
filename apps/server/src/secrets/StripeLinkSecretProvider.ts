/**
 * In-process Stripe Link secret provider driver wrapping `StripeLinkAdapter`.
 * Zero CLI spawning, immediate cache invalidation, `strictZeroBuffer`, and blocked-origin guard.
 */

import {
  deliveredOutcome,
  isBlockedApprovalUrl,
  partialOutcome,
  refusedOutcome,
  type CuaActionOutcome,
} from "@kmcode/cua-core/contract";
import {
  StripeLinkAdapter,
  mapSpendRequestStatusToOutcome,
  type CreatedSpendRequestView,
  type LinkCredentialType,
  type LinkSpendRequest,
  type OneUseSecretSink,
  type StripeLinkSdkClient,
} from "@kmcode/cua-core/payments";
import {
  STRIPE_LINK_SECRET_PROVIDER_KIND,
  SecretProviderKind,
  StripeLinkSecretField,
  StripeLinkSecretProviderConfig,
  StripeLinkSpendRequestId,
} from "@t3tools/contracts";
import { defineSecretProviderDriver } from "@t3tools/secret-provider-core/server/driver";
import { defineSecretProvider } from "@t3tools/secret-provider-core/shared/definition";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const STRIPE_LINK_REFERENCE_PREFIX = "link://spend-request/";
const MAX_REFERENCE_LENGTH = 256;
const STRIPE_LINK_REFERENCE_PATTERN =
  /^link:\/\/spend-request\/(lsrq_[A-Za-z0-9_-]{4,64})\/(card_number|exp_month|exp_year|cvc|link_pay_token|shared_payment_token)$/u;

export const STRIPE_LINK_PROVIDER_KIND = SecretProviderKind.make(STRIPE_LINK_SECRET_PROVIDER_KIND);

export interface ParsedStripeLinkReference {
  readonly spendRequestId: StripeLinkSpendRequestId;
  readonly field: StripeLinkSecretField;
}

export const parseStripeLinkReference = (
  reference: string,
): ParsedStripeLinkReference | undefined => {
  if (reference.length > MAX_REFERENCE_LENGTH) return undefined;
  const match = STRIPE_LINK_REFERENCE_PATTERN.exec(reference);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return {
    spendRequestId: match[1] as StripeLinkSpendRequestId,
    field: match[2] as StripeLinkSecretField,
  };
};

export const formatStripeLinkReference = (
  spendRequestId: string,
  field: StripeLinkSecretField,
): string => `${STRIPE_LINK_REFERENCE_PREFIX}${spendRequestId}/${field}`;

export const definition = defineSecretProvider({
  kind: STRIPE_LINK_PROVIDER_KIND,
  label: "Stripe Link",
  configSchema: StripeLinkSecretProviderConfig,
  isReference: (reference) => parseStripeLinkReference(reference) !== undefined,
  referencePlaceholder: "link://spend-request/lsrq_1234/card_number",
  invalidReferenceMessage:
    "Use a Stripe Link reference like link://spend-request/lsrq_1234/card_number (fields: card_number, exp_month, exp_year, cvc, link_pay_token, shared_payment_token).",
});

export class StripeLinkSecretProviderError extends Schema.TaggedError<StripeLinkSecretProviderError>()(
  "StripeLinkSecretProviderError",
  {
    code: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export interface StripeLinkSpendRequestWithSpt extends LinkSpendRequest {
  readonly shared_payment_token?: string | undefined;
}

export interface StripeLinkCacheInvalidator {
  readonly invalidate: (
    cacheKeys: ReadonlyArray<string>,
  ) => Effect.Effect<void> | Promise<void> | void;
}

/** Injectable in-process `@stripe/link-sdk` client service (zero CLI spawning). */
export class StripeLinkClient extends Context.Service<StripeLinkClient, StripeLinkSdkClient>()(
  "t3/secrets/StripeLinkSecretProvider/StripeLinkClient",
) {}

/** Optional cache invalidation observer/bridge for single-use Stripe Link credentials. */
export class StripeLinkCacheObserver extends Context.Service<
  StripeLinkCacheObserver,
  StripeLinkCacheInvalidator
>()("t3/secrets/StripeLinkSecretProvider/StripeLinkCacheObserver") {}

type CredentialResolutionGroup = "card" | "link_pay_token" | "shared_payment_token";

function groupForField(field: StripeLinkSecretField): CredentialResolutionGroup {
  if (field === "link_pay_token") return "link_pay_token";
  if (field === "shared_payment_token") return "shared_payment_token";
  return "card";
}

function canonicalCacheKeysForGroup(
  spendRequestId: string,
  group: CredentialResolutionGroup,
): ReadonlyArray<string> {
  if (group === "link_pay_token") {
    return [formatStripeLinkReference(spendRequestId, "link_pay_token")];
  }
  if (group === "shared_payment_token") {
    return [formatStripeLinkReference(spendRequestId, "shared_payment_token")];
  }
  return [
    formatStripeLinkReference(spendRequestId, "card_number"),
    formatStripeLinkReference(spendRequestId, "exp_month"),
    formatStripeLinkReference(spendRequestId, "exp_year"),
    formatStripeLinkReference(spendRequestId, "cvc"),
  ];
}

function createBlockedOriginGuardedClient(
  rawClient: StripeLinkSdkClient,
  onBlockedMerchantUrl: (url: string) => void,
): StripeLinkSdkClient {
  return {
    spendRequests: {
      create: (params) => rawClient.spendRequests.create(params),
      retrieve: async (id, options) => {
        const sr = await rawClient.spendRequests.retrieve(id, options);
        if (sr.merchant_url !== undefined && isBlockedApprovalUrl(sr.merchant_url)) {
          onBlockedMerchantUrl(sr.merchant_url);
          throw new StripeLinkSecretProviderError({
            code: "blocked_origin",
            message: `Spend request ${id} targets blocked Stripe Link approval origin: ${sr.merchant_url}`,
          });
        }
        return sr;
      },
      ...(rawClient.spendRequests.cancel !== undefined
        ? { cancel: (id) => rawClient.spendRequests.cancel!(id) }
        : {}),
    },
  };
}

function mapNonDeliveredOutcome<T>(
  outcome: Exclude<CuaActionOutcome<unknown>, { readonly status: "delivered" }>,
): CuaActionOutcome<T> {
  if (outcome.status === "partial") {
    return partialOutcome(outcome.message, {
      nativeStatus: outcome.nativeStatus,
      nativeCode: outcome.nativeCode,
    });
  }
  return outcome;
}

interface ResolvedGroupFields {
  readonly outcome: CuaActionOutcome<Readonly<Partial<Record<StripeLinkSecretField, string>>>>;
}

async function resolveGroupInProcess(options: {
  readonly client: StripeLinkSdkClient;
  readonly spendRequestId: string;
  readonly group: CredentialResolutionGroup;
  readonly strictZeroBuffer: boolean;
  readonly onInvalidateCache: (cacheKeys: ReadonlyArray<string>) => Promise<void>;
}): Promise<ResolvedGroupFields> {
  const { client, spendRequestId, group, strictZeroBuffer, onInvalidateCache } = options;

  if (group === "shared_payment_token") {
    const cacheKeys = canonicalCacheKeysForGroup(spendRequestId, group);
    let blockedMerchantUrl: string | undefined;
    try {
      const sr = (await client.spendRequests.retrieve(spendRequestId, {
        include: ["shared_payment_token"] as unknown as ReadonlyArray<"card" | "link_pay_token">,
      })) as StripeLinkSpendRequestWithSpt;

      if (sr.merchant_url !== undefined && isBlockedApprovalUrl(sr.merchant_url)) {
        blockedMerchantUrl = sr.merchant_url;
        return {
          outcome: refusedOutcome(
            "blocked_origin",
            `Spend request ${spendRequestId} targets blocked Stripe Link approval origin: ${blockedMerchantUrl}`,
            { details: { spendRequestId, merchantUrl: blockedMerchantUrl } },
          ),
        };
      }

      if (sr.status !== "approved") {
        return {
          outcome:
            mapSpendRequestStatusToOutcome<
              Readonly<Partial<Record<StripeLinkSecretField, string>>>
            >(sr),
        };
      }

      const bufferAmount = typeof sr.buffer_amount === "number" ? sr.buffer_amount : 0;
      if (strictZeroBuffer && bufferAmount > 0) {
        return {
          outcome: refusedOutcome(
            "buffer_exceeds_policy",
            `Spend request ${spendRequestId} carries a nonzero server buffer (${bufferAmount}) under strictZeroBuffer policy`,
            {
              details: {
                spendRequestId,
                bufferAmount,
                bufferSource: sr.buffer_source ?? "automatic",
              },
            },
          ),
        };
      }

      const token = sr.shared_payment_token;
      if (typeof token !== "string" || token.trim().length === 0) {
        return {
          outcome: refusedOutcome(
            "native_refused",
            `Spend request ${spendRequestId} did not return a shared_payment_token`,
          ),
        };
      }

      return {
        outcome: deliveredOutcome({
          data: { shared_payment_token: token },
          nativeStatus: sr.status,
        }),
      };
    } catch (error: unknown) {
      if (blockedMerchantUrl !== undefined) {
        return {
          outcome: refusedOutcome(
            "blocked_origin",
            `Spend request ${spendRequestId} targets blocked Stripe Link approval origin: ${blockedMerchantUrl}`,
            { details: { spendRequestId, merchantUrl: blockedMerchantUrl } },
          ),
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        outcome: refusedOutcome("native_refused", `Stripe Link retrieval failed: ${message}`),
      };
    } finally {
      await onInvalidateCache(cacheKeys);
    }
  }

  // Delegate `card` and `link_pay_token` strictly through `StripeLinkAdapter` from `@kmcode/cua-core/payments`.
  const ephemeralSecrets = new Map<string, string>();
  let handleSeq = 0;
  let blockedMerchantUrl: string | undefined;

  const secretSink: OneUseSecretSink = {
    mintSecretRef: (secretValue, metadata) => {
      const handle = `ephemeral:${metadata.spendRequestId}:${metadata.field}:${++handleSeq}`;
      ephemeralSecrets.set(handle, secretValue);
      return handle;
    },
  };

  const guardedClient = createBlockedOriginGuardedClient(client, (url) => {
    blockedMerchantUrl = url;
  });

  const adapter = new StripeLinkAdapter({
    client: guardedClient,
    secretSink,
    strictZeroBuffer,
    invalidateCache: async (adapterKeys) => {
      const merged = [
        ...new Set([...canonicalCacheKeysForGroup(spendRequestId, group), ...adapterKeys]),
      ];
      await onInvalidateCache(merged);
    },
  });

  try {
    const minted = await adapter.mintOneUseCredentialRefs(spendRequestId, {
      credentialType: group,
    });

    if (minted.status !== "delivered") {
      return {
        outcome:
          mapNonDeliveredOutcome<Readonly<Partial<Record<StripeLinkSecretField, string>>>>(minted),
      };
    }
    if (minted.data === undefined) {
      return {
        outcome: refusedOutcome(
          "native_refused",
          `Spend request ${spendRequestId} returned empty data`,
        ),
      };
    }

    const fields: Partial<Record<StripeLinkSecretField, string>> = {};
    if (group === "link_pay_token") {
      const token =
        minted.data.linkPayTokenRef !== undefined
          ? ephemeralSecrets.get(minted.data.linkPayTokenRef)
          : undefined;
      if (token !== undefined && token.length > 0) {
        fields.link_pay_token = token;
      }
    } else {
      const pan =
        minted.data.panRef !== undefined ? ephemeralSecrets.get(minted.data.panRef) : undefined;
      const cvc =
        minted.data.cvcRef !== undefined ? ephemeralSecrets.get(minted.data.cvcRef) : undefined;
      if (pan !== undefined && pan.length > 0) {
        fields.card_number = pan;
      }
      if (cvc !== undefined && cvc.length > 0) {
        fields.cvc = cvc;
      }
      if (minted.data.expMonth !== undefined) {
        fields.exp_month = String(minted.data.expMonth).padStart(2, "0");
      }
      if (minted.data.expYear !== undefined) {
        fields.exp_year = String(minted.data.expYear);
      }
    }

    return {
      outcome: deliveredOutcome({
        data: fields,
        nativeStatus: minted.nativeStatus,
      }),
    };
  } catch (error: unknown) {
    if (blockedMerchantUrl !== undefined) {
      return {
        outcome: refusedOutcome(
          "blocked_origin",
          `Spend request ${spendRequestId} targets blocked Stripe Link approval origin: ${blockedMerchantUrl}`,
          { details: { spendRequestId, merchantUrl: blockedMerchantUrl } },
        ),
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      outcome: refusedOutcome("native_refused", `Stripe Link resolution failed: ${message}`),
    };
  } finally {
    // Wipe ephemeral secret map immediately after copying resolved fields out.
    ephemeralSecrets.clear();
  }
}

export interface StripeLinkSecretProviderService {
  readonly createSpendRequest: (params: {
    readonly amount: number;
    readonly currency: string;
    readonly context: string;
    readonly merchantName?: string | undefined;
    readonly merchantUrl?: string | undefined;
    readonly merchantAccountId?: string | undefined;
    readonly credentialType?: LinkCredentialType | undefined;
    readonly idempotencyKey?: string | undefined;
    readonly zeroBuffer?: boolean | undefined;
    readonly test?: boolean | undefined;
  }) => Effect.Effect<CuaActionOutcome<CreatedSpendRequestView>>;
  readonly reconcileSpendRequest: (
    spendRequestId: string,
  ) => Effect.Effect<CuaActionOutcome<LinkSpendRequest>>;
  readonly resolveReference: (
    reference: string,
    options?: { readonly strictZeroBuffer?: boolean | undefined },
  ) => Effect.Effect<CuaActionOutcome<string>>;
}

export class StripeLinkSecretProvider extends Context.Service<
  StripeLinkSecretProvider,
  StripeLinkSecretProviderService
>()("t3/secrets/StripeLinkSecretProvider") {}

export const makeStripeLinkSecretProvider = (options: {
  readonly client: StripeLinkSdkClient;
  readonly strictZeroBuffer?: boolean | undefined;
  readonly onInvalidateCache?: (
    cacheKeys: ReadonlyArray<string>,
  ) => Effect.Effect<void> | Promise<void> | void;
}): StripeLinkSecretProviderService => {
  const invokeInvalidate = async (cacheKeys: ReadonlyArray<string>): Promise<void> => {
    const result = options.onInvalidateCache?.(cacheKeys);
    if (result === undefined) return;
    if (Effect.isEffect(result)) {
      await Effect.runPromise(result);
    } else {
      await result;
    }
  };

  const baseAdapter = new StripeLinkAdapter({
    client: options.client,
    secretSink: {
      mintSecretRef: () => {
        throw new StripeLinkSecretProviderError({
          code: "invalid_state",
          message: "Use resolveReference() to mint and resolve single-use Stripe Link credentials.",
        });
      },
    },
    strictZeroBuffer: options.strictZeroBuffer === true,
    invalidateCache: invokeInvalidate,
  });

  const createSpendRequest: StripeLinkSecretProviderService["createSpendRequest"] = (params) =>
    Effect.tryPromise({
      try: () => baseAdapter.createSpendRequest(params),
      catch: (cause) =>
        new StripeLinkSecretProviderError({
          code: "create_failed",
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    }).pipe(
      Effect.catch((error) => Effect.succeed(refusedOutcome("native_refused", error.message))),
    );

  const reconcileSpendRequest: StripeLinkSecretProviderService["reconcileSpendRequest"] = (
    spendRequestId,
  ) =>
    Effect.tryPromise({
      try: () => baseAdapter.reconcileSpendRequest(spendRequestId),
      catch: (cause) =>
        new StripeLinkSecretProviderError({
          code: "reconcile_failed",
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    }).pipe(
      Effect.catch((error) => Effect.succeed(refusedOutcome("native_refused", error.message))),
    );

  const resolveReference: StripeLinkSecretProviderService["resolveReference"] = Effect.fn(
    "StripeLinkSecretProvider.resolveReference",
  )(function* (reference, resolveOptions) {
    const parsed = parseStripeLinkReference(reference);
    if (parsed === undefined) {
      return refusedOutcome("invalid_argument", definition.invalidReferenceMessage);
    }

    const resolved = yield* Effect.tryPromise({
      try: () =>
        resolveGroupInProcess({
          client: options.client,
          spendRequestId: parsed.spendRequestId,
          group: groupForField(parsed.field),
          strictZeroBuffer: resolveOptions?.strictZeroBuffer ?? options.strictZeroBuffer === true,
          onInvalidateCache: invokeInvalidate,
        }),
      catch: (cause) =>
        new StripeLinkSecretProviderError({
          code: "resolve_failed",
          message: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          outcome: refusedOutcome("native_refused", error.message),
        } satisfies ResolvedGroupFields),
      ),
    );

    if (resolved.outcome.status !== "delivered") {
      return mapNonDeliveredOutcome<string>(resolved.outcome);
    }

    const value = resolved.outcome.data?.[parsed.field];
    if (value === undefined || value.trim().length === 0) {
      return refusedOutcome(
        "native_refused",
        `Spend request ${parsed.spendRequestId} did not include field "${parsed.field}"`,
      );
    }

    return deliveredOutcome({
      data: value,
      nativeStatus: resolved.outcome.nativeStatus,
    });
  });

  return StripeLinkSecretProvider.of({
    createSpendRequest,
    reconcileSpendRequest,
    resolveReference,
  });
};

export const layer = (options: Parameters<typeof makeStripeLinkSecretProvider>[0]) =>
  Layer.succeed(StripeLinkSecretProvider, makeStripeLinkSecretProvider(options));

/** Builds a `SecretResolver`-compatible in-process Stripe Link secret provider driver. */
export const makeStripeLinkSecretProviderDriver = (options?: {
  readonly client?: StripeLinkSdkClient | undefined;
  readonly onInvalidateCache?: (
    cacheKeys: ReadonlyArray<string>,
  ) => Effect.Effect<void> | Promise<void> | void;
}) =>
  defineSecretProviderDriver({
    kind: definition.kind,
    definition,
    read: Effect.fn("StripeLinkSecretProviderDriver.read")(function* (config, references) {
      const contextClient = yield* Effect.serviceOption(StripeLinkClient);
      const client = options?.client ?? Option.getOrUndefined(contextClient);
      if (client === undefined) {
        yield* Effect.logWarning(
          "Stripe Link secret provider has no in-process client configured; refusing resolution.",
        );
        return references.map(() => undefined);
      }

      const services = yield* Effect.context<never>();
      const runWithServices = Effect.runPromiseWith(services);
      const contextObserver = yield* Effect.serviceOption(StripeLinkCacheObserver);
      const notifyInvalidation = async (cacheKeys: ReadonlyArray<string>): Promise<void> => {
        const direct = options?.onInvalidateCache?.(cacheKeys);
        if (direct !== undefined) {
          if (Effect.isEffect(direct)) {
            await runWithServices(direct);
          } else {
            await direct;
          }
        }
        if (Option.isSome(contextObserver)) {
          const observed = contextObserver.value.invalidate(cacheKeys);
          if (observed !== undefined) {
            if (Effect.isEffect(observed)) {
              await runWithServices(observed);
            } else {
              await observed;
            }
          }
        }
      };

      const parsedRefs = references.map((ref) => parseStripeLinkReference(ref));
      const groups = new Map<
        string,
        { readonly spendRequestId: string; readonly group: CredentialResolutionGroup }
      >();

      for (const parsed of parsedRefs) {
        if (parsed === undefined) continue;
        const group = groupForField(parsed.field);
        const key = `${parsed.spendRequestId}\u0000${group}`;
        if (!groups.has(key)) {
          groups.set(key, { spendRequestId: parsed.spendRequestId, group });
        }
      }

      const strictZeroBuffer = config.strictZeroBuffer === true;
      const groupResults = new Map<
        string,
        Readonly<Partial<Record<StripeLinkSecretField, string>>>
      >();

      for (const [key, entry] of groups) {
        const resolved = yield* Effect.tryPromise({
          try: () =>
            resolveGroupInProcess({
              client,
              spendRequestId: entry.spendRequestId,
              group: entry.group,
              strictZeroBuffer,
              onInvalidateCache: notifyInvalidation,
            }),
          catch: (cause) =>
            new StripeLinkSecretProviderError({
              code: "resolve_failed",
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Stripe Link secret resolution failed", {
              code: error.code,
              spendRequestId: entry.spendRequestId,
            }).pipe(
              Effect.as({
                outcome: refusedOutcome("native_refused", error.message),
              } satisfies ResolvedGroupFields),
            ),
          ),
        );

        if (resolved.outcome.status === "delivered" && resolved.outcome.data !== undefined) {
          groupResults.set(key, resolved.outcome.data);
        } else if (resolved.outcome.status === "unknown") {
          yield* Effect.logWarning(
            "Stripe Link spend request outcome is ambiguous; refusing read without auto-retry",
            {
              spendRequestId: entry.spendRequestId,
              reason: resolved.outcome.reason,
              prohibitAutoRetry: resolved.outcome.prohibitAutoRetry,
            },
          );
        } else if (resolved.outcome.status === "refused") {
          yield* Effect.logWarning("Stripe Link spend request resolution refused", {
            spendRequestId: entry.spendRequestId,
            refusalCode: resolved.outcome.refusalCode,
          });
        }
      }

      return parsedRefs.map((parsed) => {
        if (parsed === undefined) return undefined;
        const key = `${parsed.spendRequestId}\u0000${groupForField(parsed.field)}`;
        const value = groupResults.get(key)?.[parsed.field];
        return value !== undefined && value.trim().length > 0 ? value : undefined;
      });
    }),
  });

export const driver = makeStripeLinkSecretProviderDriver();
