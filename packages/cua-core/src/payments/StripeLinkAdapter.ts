/**
 * In-process Stripe Link Agent Wallet adapter for `@stripe/link-sdk` (RFC 8628 Device Flow).
 * Enforces blocked origins, buffer disclosure, 4-state mapping, and one-use `secretRef` minting with immediate cache invalidation.
 */

import {
  deliveredOutcome,
  isBlockedApprovalUrl,
  partialOutcome,
  refusedOutcome,
  unknownOutcome,
  type CuaActionOutcome,
} from "../contract.ts";

export const LINK_PUBLIC_DEVICE_CLIENT_ID = "lwlpk_U7Qy7ThG69STZk";

export const LINK_REF_PATTERN =
  /^link:\/\/spend-request\/(lsrq_[A-Za-z0-9_-]{4,64})\/(card\.number|card\.cvc|card\.exp_month|card\.exp_year|link_pay_token)$/u;

export type LinkSecretField =
  | "card.cvc"
  | "card.exp_month"
  | "card.exp_year"
  | "card.number"
  | "link_pay_token";

export interface ParsedLinkSecretRef {
  readonly spendRequestId: string;
  readonly field: LinkSecretField;
}

export function parseLinkSecretRef(ref: string): ParsedLinkSecretRef | undefined {
  if (ref.length > 160) return undefined;
  const match = LINK_REF_PATTERN.exec(ref);
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { spendRequestId: match[1], field: match[2] as LinkSecretField };
}

export function buildLinkSecretRef(spendRequestId: string, field: LinkSecretField): string {
  return `link://spend-request/${spendRequestId}/${field}`;
}

export type LinkCredentialType = "card" | "link_pay_token" | "shared_payment_token";

export type LinkSpendRequestStatus =
  | "approved"
  | "canceled"
  | "created"
  | "denied"
  | "expired"
  | "failed"
  | "pending_approval"
  | "requires_action"
  | "submitted"
  | "succeeded"
  | (string & Record<never, never>);

export interface LinkBillingAddress {
  readonly name?: string | undefined;
  readonly line1?: string | undefined;
  readonly line2?: string | undefined;
  readonly city?: string | undefined;
  readonly state?: string | undefined;
  readonly postal_code?: string | undefined;
  readonly country?: string | undefined;
}

export interface LinkNextAction {
  readonly type?: string | undefined;
  readonly resolution?:
    | "auto_resume"
    | "create_new_spend_request_after_completion"
    | string
    | undefined;
  readonly display_message?: string | undefined;
  readonly action_url?: string | undefined;
}

export interface LinkSpendRequest {
  readonly id: string;
  readonly status: LinkSpendRequestStatus;
  readonly amount?: number | undefined;
  readonly buffer_amount?: number | null | undefined;
  readonly buffer_source?: "automatic" | "manually_set" | null | undefined;
  readonly currency?: string | undefined;
  readonly merchant_name?: string | undefined;
  readonly merchant_url?: string | undefined;
  readonly context?: string | undefined;
  readonly credential_type?: LinkCredentialType | undefined;
  readonly card_brand?: string | undefined;
  readonly card_last4?: string | undefined;
  readonly approval_url?: string | undefined;
  readonly card?:
    | {
        readonly id: string;
        readonly brand: string;
        readonly exp_month: number;
        readonly exp_year: number;
        readonly number: string;
        readonly cvc?: string | undefined;
        readonly billing_address?: LinkBillingAddress | undefined;
        readonly valid_until?: string | undefined;
      }
    | undefined;
  readonly link_pay_token?: string | undefined;
  readonly status_details?:
    | {
        readonly failed?: {
          readonly code: string;
          readonly next_action?: LinkNextAction | null;
        } | null;
        readonly requires_action?: {
          readonly failure_code?: string | null;
          readonly next_action?: LinkNextAction | null;
        } | null;
      }
    | null
    | undefined;
  readonly payment_status_details?:
    | {
        readonly outcome: "failure" | "success";
        readonly code?: string | null | undefined;
        readonly decline_code?: string | null | undefined;
      }
    | null
    | undefined;
}

export interface LinkCreateSpendRequestParams {
  readonly credential_type?: LinkCredentialType | undefined;
  readonly merchant_name?: string | undefined;
  readonly merchant_url?: string | undefined;
  readonly merchant_account_id?: string | undefined;
  readonly amount: number;
  readonly currency: string;
  readonly context: string;
  readonly idempotency_key?: string | undefined;
  readonly request_approval?: boolean | undefined;
  readonly buffer_amount?: number | undefined;
  readonly test?: boolean | undefined;
}

export interface StripeLinkSdkClient {
  readonly spendRequests: {
    create(params: LinkCreateSpendRequestParams): Promise<LinkSpendRequest>;
    retrieve(
      id: string,
      options?: { readonly include?: ReadonlyArray<"card" | "link_pay_token"> | undefined },
    ): Promise<LinkSpendRequest>;
    cancel?(id: string): Promise<LinkSpendRequest>;
  };
}

export interface OneUseSecretSink {
  mintSecretRef(
    secretValue: string,
    metadata: {
      readonly spendRequestId: string;
      readonly field: LinkSecretField;
      readonly validUntil?: string | undefined;
    },
  ): Promise<string> | string;
}

export interface BufferDisclosure {
  readonly requestedAmount: number;
  readonly bufferAmount: number;
  readonly maxAuthorizedAmount: number;
  readonly bufferSource: "automatic" | "manually_set" | "unknown";
  readonly zeroBufferRequested: boolean;
  readonly serverRejectedBufferParam: boolean;
  readonly requiresUserNotice: boolean;
  readonly notice?: string | undefined;
}

export interface CreatedSpendRequestView {
  readonly spendRequestId: string;
  readonly status: LinkSpendRequestStatus;
  readonly approvalUrl?: string | undefined;
  readonly outOfBandOnly: true;
  readonly bufferDisclosure: BufferDisclosure;
}

export interface MintedCredentialHandles {
  readonly spendRequestId: string;
  readonly credentialType: LinkCredentialType;
  readonly panRef?: string | undefined;
  readonly cvcRef?: string | undefined;
  readonly linkPayTokenRef?: string | undefined;
  readonly brand?: string | undefined;
  readonly last4?: string | undefined;
  readonly expMonth?: number | undefined;
  readonly expYear?: number | undefined;
  readonly validUntil?: string | undefined;
  readonly billingAddress?: LinkBillingAddress | undefined;
}

export interface StripeLinkAdapterOptions {
  readonly client: StripeLinkSdkClient;
  readonly secretSink: OneUseSecretSink;
  /** Invoked immediately after reading single-use credentials so zero plaintext lingers in caches. */
  readonly invalidateCache: (cacheKeys: ReadonlyArray<string>) => Promise<void> | void;
  /** When true, attempts `buffer_amount: 0` on create and refuses minting if `buffer_amount > 0`. */
  readonly strictZeroBuffer?: boolean | undefined;
}

function isUnknownBufferParamError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unknown\s+(?:param|parameter|flag).*buffer_amount|buffer_amount.*unknown/iu.test(message);
}

function buildBufferDisclosure(
  requestedAmount: number,
  sr: LinkSpendRequest,
  zeroBufferRequested: boolean,
  serverRejectedBufferParam: boolean,
): BufferDisclosure {
  const bufferAmount =
    typeof sr.buffer_amount === "number" && sr.buffer_amount > 0 ? sr.buffer_amount : 0;
  const bufferSource = sr.buffer_source ?? (bufferAmount > 0 ? "automatic" : "unknown");
  const requiresUserNotice = bufferAmount > 0;
  return {
    requestedAmount,
    bufferAmount,
    maxAuthorizedAmount: requestedAmount + bufferAmount,
    bufferSource,
    zeroBufferRequested,
    serverRejectedBufferParam,
    requiresUserNotice,
    ...(requiresUserNotice
      ? {
          notice: `Stripe Link added a ${bufferSource} buffer of ${bufferAmount} minor units (maximum authorized ceiling: ${requestedAmount + bufferAmount}). Confirm before approving.`,
        }
      : {}),
  };
}

export function mapSpendRequestStatusToOutcome<TData = LinkSpendRequest>(
  sr: LinkSpendRequest,
  data?: TData,
): CuaActionOutcome<TData> {
  switch (sr.status) {
    case "created":
    case "pending_approval":
      return partialOutcome(`Spend request ${sr.id} is awaiting out-of-band user approval`, {
        data,
        nativeStatus: sr.status,
      });

    case "requires_action": {
      const nextAction = sr.status_details?.requires_action?.next_action;
      if (nextAction?.resolution === "auto_resume") {
        return partialOutcome(
          nextAction.display_message ??
            `Spend request ${sr.id} requires step-up action (auto-resume)`,
          { data, nativeStatus: sr.status, nativeCode: nextAction.type },
        );
      }
      return refusedOutcome(
        "payment_requires_new_request",
        nextAction?.display_message ??
          `Spend request ${sr.id} requires user remediation before creating a new spend request`,
        {
          nativeStatus: sr.status,
          nativeCode: sr.status_details?.requires_action?.failure_code ?? nextAction?.type,
        },
      );
    }

    case "approved":
    case "succeeded":
      return deliveredOutcome({
        data,
        message: `Spend request ${sr.id} is ${sr.status}`,
        nativeStatus: sr.status,
      });

    case "denied":
      return refusedOutcome("payment_denied", `User denied spend request ${sr.id}`, {
        nativeStatus: sr.status,
      });

    case "expired":
      return refusedOutcome("payment_expired", `Spend request ${sr.id} expired`, {
        nativeStatus: sr.status,
      });

    case "canceled":
      return refusedOutcome("payment_canceled", `Spend request ${sr.id} was canceled`, {
        nativeStatus: sr.status,
      });

    case "failed":
      return refusedOutcome(
        "payment_failed",
        `Spend request ${sr.id} failed (${sr.payment_status_details?.decline_code ?? sr.status_details?.failed?.code ?? "unknown_failure"})`,
        {
          nativeStatus: sr.status,
          nativeCode:
            sr.payment_status_details?.decline_code ??
            sr.payment_status_details?.code ??
            sr.status_details?.failed?.code ??
            undefined,
        },
      );

    case "submitted":
      return unknownOutcome(
        "payment_outcome_ambiguous",
        `Spend request ${sr.id} is submitted (payment in flight); do not auto-retry or create a duplicate spend request`,
        { nativeStatus: "submitted" },
      );

    default:
      return unknownOutcome(
        "payment_outcome_ambiguous",
        `Unrecognized Link spend request status "${String(sr.status)}"; refusing automatic retry`,
        { nativeStatus: String(sr.status) },
      );
  }
}

export class StripeLinkAdapter {
  private readonly client: StripeLinkSdkClient;
  private readonly secretSink: OneUseSecretSink;
  private readonly invalidateCache: (cacheKeys: ReadonlyArray<string>) => Promise<void> | void;
  private readonly strictZeroBuffer: boolean;

  constructor(options: StripeLinkAdapterOptions) {
    this.client = options.client;
    this.secretSink = options.secretSink;
    this.invalidateCache = options.invalidateCache;
    this.strictZeroBuffer = options.strictZeroBuffer === true;
  }

  async createSpendRequest(params: {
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
  }): Promise<CuaActionOutcome<CreatedSpendRequestView>> {
    if (!Number.isInteger(params.amount) || params.amount <= 0) {
      return refusedOutcome("invalid_argument", "Spend request amount must be a positive integer");
    }

    if (params.context.trim().length < 100) {
      return refusedOutcome(
        "invalid_argument",
        "Spend request context must be at least 100 characters for user approval clarity",
      );
    }

    if (params.merchantUrl !== undefined && isBlockedApprovalUrl(params.merchantUrl)) {
      return refusedOutcome(
        "blocked_origin",
        `Merchant URL cannot target a blocked Stripe Link approval origin: ${params.merchantUrl}`,
      );
    }

    const requestZeroBuffer = params.zeroBuffer ?? this.strictZeroBuffer;
    const basePayload: LinkCreateSpendRequestParams = {
      amount: params.amount,
      currency: params.currency.toLowerCase(),
      context: params.context,
      request_approval: true,
      ...(params.credentialType !== undefined ? { credential_type: params.credentialType } : {}),
      ...(params.merchantName !== undefined ? { merchant_name: params.merchantName } : {}),
      ...(params.merchantUrl !== undefined ? { merchant_url: params.merchantUrl } : {}),
      ...(params.merchantAccountId !== undefined
        ? { merchant_account_id: params.merchantAccountId }
        : {}),
      ...(params.idempotencyKey !== undefined ? { idempotency_key: params.idempotencyKey } : {}),
      ...(params.test === true ? { test: true } : {}),
    };

    let serverRejectedBufferParam = false;
    let sr: LinkSpendRequest;
    try {
      sr = await this.client.spendRequests.create(
        requestZeroBuffer ? { ...basePayload, buffer_amount: 0 } : basePayload,
      );
    } catch (error: unknown) {
      if (requestZeroBuffer && isUnknownBufferParamError(error)) {
        serverRejectedBufferParam = true;
        sr = await this.client.spendRequests.create(basePayload);
      } else {
        const message = error instanceof Error ? error.message : String(error);
        return refusedOutcome("native_refused", `Link spend request creation failed: ${message}`);
      }
    }

    const view: CreatedSpendRequestView = {
      spendRequestId: sr.id,
      status: sr.status,
      ...(sr.approval_url !== undefined ? { approvalUrl: sr.approval_url } : {}),
      outOfBandOnly: true,
      bufferDisclosure: buildBufferDisclosure(
        params.amount,
        sr,
        requestZeroBuffer,
        serverRejectedBufferParam,
      ),
    };

    return mapSpendRequestStatusToOutcome(sr, view);
  }

  async reconcileSpendRequest(spendRequestId: string): Promise<CuaActionOutcome<LinkSpendRequest>> {
    const sr = await this.client.spendRequests.retrieve(spendRequestId);
    return mapSpendRequestStatusToOutcome(sr, sr);
  }

  /**
   * Fetches single-use PAN/CVC or `link_pay_token` strictly in-process, mints
   * one-use `secret-ref:` handles, and immediately invokes `invalidateCache()`
   * so zero raw payment material remains cached or leaves the host boundary.
   */
  async mintOneUseCredentialRefs(
    spendRequestId: string,
    options?: {
      readonly credentialType?: "card" | "link_pay_token" | undefined;
      readonly allowNonZeroBuffer?: boolean | undefined;
    },
  ): Promise<CuaActionOutcome<MintedCredentialHandles>> {
    const credentialType = options?.credentialType ?? "card";
    const cacheKeys: ReadonlyArray<string> =
      credentialType === "link_pay_token"
        ? [buildLinkSecretRef(spendRequestId, "link_pay_token")]
        : [
            buildLinkSecretRef(spendRequestId, "card.number"),
            buildLinkSecretRef(spendRequestId, "card.cvc"),
            buildLinkSecretRef(spendRequestId, "card.exp_month"),
            buildLinkSecretRef(spendRequestId, "card.exp_year"),
          ];

    try {
      const sr = await this.client.spendRequests.retrieve(spendRequestId, {
        include: [credentialType],
      });

      if (sr.status !== "approved") {
        return mapSpendRequestStatusToOutcome<MintedCredentialHandles>(sr);
      }

      const bufferAmount = typeof sr.buffer_amount === "number" ? sr.buffer_amount : 0;
      if (this.strictZeroBuffer && options?.allowNonZeroBuffer !== true && bufferAmount > 0) {
        return refusedOutcome(
          "buffer_exceeds_policy",
          `Spend request ${spendRequestId} carries a nonzero server buffer (${bufferAmount}) under strictZeroBuffer policy`,
          {
            details: {
              spendRequestId,
              bufferAmount,
              bufferSource: sr.buffer_source ?? "automatic",
            },
          },
        );
      }

      if (credentialType === "link_pay_token") {
        if (sr.link_pay_token === undefined || sr.link_pay_token.length === 0) {
          return refusedOutcome(
            "native_refused",
            `Spend request ${spendRequestId} did not return a link_pay_token`,
          );
        }
        const linkPayTokenRef = await this.secretSink.mintSecretRef(sr.link_pay_token, {
          spendRequestId,
          field: "link_pay_token",
        });
        return deliveredOutcome({
          data: {
            spendRequestId,
            credentialType: "link_pay_token",
            linkPayTokenRef,
          },
          nativeStatus: sr.status,
        });
      }

      const card = sr.card;
      if (card === undefined || card.number.length === 0) {
        return refusedOutcome(
          "native_refused",
          `Spend request ${spendRequestId} did not return single-use card credentials`,
        );
      }

      const panRef = await this.secretSink.mintSecretRef(card.number, {
        spendRequestId,
        field: "card.number",
        validUntil: card.valid_until,
      });
      const cvcRef =
        card.cvc !== undefined && card.cvc.length > 0
          ? await this.secretSink.mintSecretRef(card.cvc, {
              spendRequestId,
              field: "card.cvc",
              validUntil: card.valid_until,
            })
          : undefined;

      return deliveredOutcome({
        data: {
          spendRequestId,
          credentialType: "card",
          panRef,
          ...(cvcRef !== undefined ? { cvcRef } : {}),
          brand: card.brand,
          last4: sr.card_last4 ?? card.number.slice(-4),
          expMonth: card.exp_month,
          expYear: card.exp_year,
          ...(card.valid_until !== undefined ? { validUntil: card.valid_until } : {}),
          ...(card.billing_address !== undefined ? { billingAddress: card.billing_address } : {}),
        },
        nativeStatus: sr.status,
      });
    } finally {
      await this.invalidateCache(cacheKeys);
    }
  }
}
