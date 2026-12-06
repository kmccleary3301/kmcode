import type {
  AntigravityAuthMethod,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { antigravityAuthUsesBrowser } from "./antigravityAuthSupport.ts";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "./providerUsageLimits.ts";

const PRIMARY_CLOUDCODE_BASE_URL = "https://daily-cloudcode-pa.googleapis.com";
const FALLBACK_CLOUDCODE_BASE_URL = "https://cloudcode-pa.googleapis.com";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
// Google returns the Gemini quota group, with its weekly limit, only to the
// `antigravity/acp` client the agent itself identifies as. The flat
// `antigravity/<version>` form gets the Claude and GPT group alone.
const ANTIGRAVITY_USER_AGENT = "antigravity/acp/1.3.0 (aidev_client)";
const ANTIGRAVITY_CLIENT_NAME = "antigravity";

const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const METADATA_CACHE_TTL_MS = 15 * 60_000;
const REQUEST_TIMEOUT = "15 seconds";

const AcpTokenFile = Schema.Struct({
  client_id: Schema.optional(Schema.String),
  client_secret: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
  token_uri: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
});
const decodeAcpTokenFile = Schema.decodeEffect(Schema.fromJsonString(AcpTokenFile));

const OAuthTokenResponse = Schema.Struct({
  access_token: Schema.String,
  expires_in: Schema.optional(Schema.Number),
});

const UserInfoResponse = Schema.Struct({
  email: Schema.optional(Schema.String),
});

const CloudCodeTier = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
});

const LoadCodeAssistResponse = Schema.Struct({
  cloudaicompanionProject: Schema.optional(Schema.NullOr(Schema.String)),
  paidTier: Schema.optional(Schema.NullOr(CloudCodeTier)),
  currentTier: Schema.optional(Schema.NullOr(CloudCodeTier)),
});

const SummaryBucketSchema = Schema.Struct({
  bucketId: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remainingFraction: Schema.optional(Schema.Number),
  resetTime: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});

const SummaryGroupSchema = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  buckets: Schema.optional(Schema.Array(SummaryBucketSchema)),
});

export const AntigravityQuotaSummaryResponse = Schema.Struct({
  groups: Schema.optional(Schema.Array(SummaryGroupSchema)),
});

const QuotaBucketSchema = Schema.Struct({
  modelId: Schema.optional(Schema.String),
  tokenType: Schema.optional(Schema.String),
  remainingFraction: Schema.optional(Schema.Number),
  resetTime: Schema.optional(Schema.String),
});

export const AntigravityUserQuotaResponse = Schema.Struct({
  buckets: Schema.optional(Schema.Array(QuotaBucketSchema)),
});

export type AntigravityQuotaSummary = typeof AntigravityQuotaSummaryResponse.Type;
export type AntigravityUserQuota = typeof AntigravityUserQuotaResponse.Type;

export interface AntigravityAccountReadResult {
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly usageLimits: ServerProviderUsageLimits;
}

interface AntigravityAccountCacheEntry {
  readonly refreshTokenHash: string;
  readonly accessToken: string | undefined;
  readonly accessTokenExpiresAtMs: number;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly projectId: string | undefined;
  readonly metadataFetchedAtMs: number;
}

export interface AntigravityAccountCache {
  readonly get: Effect.Effect<AntigravityAccountCacheEntry | null>;
  readonly set: (entry: AntigravityAccountCacheEntry | null) => Effect.Effect<void>;
  readonly clear: Effect.Effect<void>;
}

export const makeAntigravityAccountCache = (): Effect.Effect<AntigravityAccountCache> =>
  Ref.make<AntigravityAccountCacheEntry | null>(null).pipe(
    Effect.map((ref) => ({
      get: Ref.get(ref),
      set: (entry) => Ref.set(ref, entry),
      clear: Ref.set(ref, null),
    })),
  );

function isoFromString(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
}

function normalizeId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function cleanGroupName(displayName: string | undefined): string {
  const trimmed = displayName?.trim() ?? "";
  if (!trimmed) return "";
  return trimmed
    .replace(/\s+models$/i, "")
    .replace(/\s+and\s+/i, " & ")
    .trim();
}

function classifySummaryWindow(bucket: typeof SummaryBucketSchema.Type): {
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly windowDurationMins?: number;
  readonly periodLabel: string;
} {
  const hint = `${bucket.window ?? ""} ${bucket.displayName ?? ""} ${bucket.bucketId ?? ""}`
    .trim()
    .toLowerCase();
  if (/\b5h\b|5\s*h|session/.test(hint)) {
    return { kind: "session", windowDurationMins: SESSION_MINS, periodLabel: "Session" };
  }
  if (/week|7d/.test(hint)) {
    return { kind: "weekly", windowDurationMins: WEEK_MINS, periodLabel: "Weekly" };
  }
  if (/month|30d/.test(hint)) {
    return { kind: "monthly", periodLabel: "Monthly" };
  }
  return {
    kind: "other",
    periodLabel: bucket.displayName?.trim() || bucket.window?.trim() || "Quota",
  };
}

function pickTightestModelBucket(
  buckets: ReadonlyArray<typeof QuotaBucketSchema.Type>,
): { readonly remainingFraction: number; readonly resetsAt: string | undefined } | undefined {
  let tightest:
    | {
        readonly remainingFraction: number;
        readonly resetsAt: string | undefined;
        readonly resetMs: number;
      }
    | undefined;
  for (const bucket of buckets) {
    if (
      typeof bucket.remainingFraction !== "number" ||
      !Number.isFinite(bucket.remainingFraction)
    ) {
      continue;
    }
    const clamped = Math.max(0, Math.min(1, bucket.remainingFraction));
    const resetsAt = isoFromString(bucket.resetTime);
    const resetMs = resetsAt ? Date.parse(resetsAt) : Number.POSITIVE_INFINITY;
    if (
      tightest === undefined ||
      clamped < tightest.remainingFraction ||
      (clamped === tightest.remainingFraction && resetMs < tightest.resetMs)
    ) {
      tightest = { remainingFraction: clamped, resetsAt, resetMs };
    }
  }
  return tightest === undefined
    ? undefined
    : { remainingFraction: tightest.remainingFraction, resetsAt: tightest.resetsAt };
}

function isGeminiSummaryBucket(
  groupName: string,
  bucket: typeof SummaryBucketSchema.Type,
): boolean {
  const hint = `${groupName} ${bucket.bucketId ?? ""} ${bucket.displayName ?? ""}`;
  return /gemini/i.test(hint);
}

/**
 * Extracts Antigravity's Gemini quota from `retrieveUserQuotaSummary` and
 * `retrieveUserQuota`, ignoring third-party (Claude/GPT) and internal
 * (`tab_*` / `chat_*`) buckets.
 *
 * The weekly limit exists only in `retrieveUserQuotaSummary`. When that call
 * fails or carries no Gemini 5-hour bucket, the per-model Gemini buckets of
 * `retrieveUserQuota` still supply the 5-hour session window.
 */
export function antigravityQuotaToLimits(input: {
  readonly summary: AntigravityQuotaSummary | undefined;
  readonly quota: AntigravityUserQuota | undefined;
  readonly checkedAt: string;
  readonly credentialFingerprint?: string | undefined;
}): ServerProviderUsageLimits {
  const byId = new Map<string, ServerProviderUsageWindow>();
  const upsertWindow = (window: ServerProviderUsageWindow) => {
    const existing = byId.get(window.id);
    if (existing === undefined || window.usedPercent > existing.usedPercent) {
      byId.set(window.id, window);
    }
  };

  for (const group of input.summary?.groups ?? []) {
    const groupName = cleanGroupName(group.displayName);
    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled === true) continue;
      if (!isGeminiSummaryBucket(groupName, bucket)) continue;
      if (
        typeof bucket.remainingFraction !== "number" ||
        !Number.isFinite(bucket.remainingFraction)
      ) {
        continue;
      }
      const { kind, windowDurationMins, periodLabel } = classifySummaryWindow(bucket);
      const id =
        normalizeId(bucket.bucketId ?? "") ||
        normalizeId(`${groupName || "gemini"}_${kind}`) ||
        `gemini_${kind}`;
      const label = groupName ? `${periodLabel} · ${groupName}` : `${periodLabel} · Gemini`;
      const resetsAt = isoFromString(bucket.resetTime);
      upsertWindow({
        id,
        kind,
        label,
        ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
        usedPercent: clampPercent((1 - bucket.remainingFraction) * 100),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      });
    }
  }

  const modelBuckets = (input.quota?.buckets ?? []).filter((bucket) => {
    const modelId = bucket.modelId?.trim();
    return Boolean(modelId) && !/^(tab_|chat_)/i.test(modelId!);
  });

  const existingWindows = [...byId.values()];
  const hasGeminiSession = existingWindows.some((window) => window.kind === "session");
  if (!hasGeminiSession) {
    const tightestGemini = pickTightestModelBucket(
      modelBuckets.filter((bucket) => /^gemini/i.test(bucket.modelId?.trim() ?? "")),
    );
    if (tightestGemini !== undefined) {
      upsertWindow({
        id: "gemini_5h",
        kind: "session",
        label: "Session · Gemini",
        windowDurationMins: SESSION_MINS,
        usedPercent: clampPercent((1 - tightestGemini.remainingFraction) * 100),
        ...(tightestGemini.resetsAt !== undefined ? { resetsAt: tightestGemini.resetsAt } : {}),
      });
    }
  }

  return {
    ...makeUsageLimits({ checkedAt: input.checkedAt, windows: byId.values() }),
    ...(input.credentialFingerprint !== undefined
      ? { credentialFingerprint: input.credentialFingerprint }
      : {}),
  };
}

function isAllowedGoogleTokenUri(rawUri: string): boolean {
  try {
    const parsed = new URL(rawUri);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "oauth2.googleapis.com" || parsed.hostname.endsWith(".googleapis.com"))
    );
  } catch {
    return false;
  }
}

const sha256Hex = (crypto: Crypto.Crypto, value: string) =>
  crypto
    .digest("SHA-256", new TextEncoder().encode(value))
    .pipe(Effect.map(Hex.encode), Effect.orDie);

type CloudCodeCallResult<A> =
  | { readonly _tag: "Ok"; readonly value: A }
  | { readonly _tag: "Unauthorized" }
  | { readonly _tag: "Failed" };

function postCloudCode<A, I>(
  client: HttpClient.HttpClient,
  url: string,
  accessToken: string,
  body: Record<string, unknown>,
  schema: Schema.Codec<A, I>,
): Effect.Effect<CloudCodeCallResult<A>> {
  const request = HttpClientRequest.post(url).pipe(
    HttpClientRequest.bearerToken(accessToken),
    HttpClientRequest.setHeaders({
      "user-agent": ANTIGRAVITY_USER_AGENT,
      "x-client-name": ANTIGRAVITY_CLIENT_NAME,
    }),
    HttpClientRequest.bodyJsonUnsafe(body),
  );
  return client.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status === 401
        ? Effect.succeed<CloudCodeCallResult<A>>({ _tag: "Unauthorized" })
        : HttpClientResponse.filterStatusOk(response).pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
            Effect.map((value): CloudCodeCallResult<A> => ({ _tag: "Ok", value })),
          ),
    ),
    Effect.orElseSucceed((): CloudCodeCallResult<A> => ({ _tag: "Failed" })),
  );
}

function loadCodeAssist(
  client: HttpClient.HttpClient,
  accessToken: string,
): Effect.Effect<CloudCodeCallResult<typeof LoadCodeAssistResponse.Type>> {
  const payload = { metadata: { ideType: "ANTIGRAVITY" } };
  return postCloudCode(
    client,
    `${PRIMARY_CLOUDCODE_BASE_URL}/v1internal:loadCodeAssist`,
    accessToken,
    payload,
    LoadCodeAssistResponse,
  ).pipe(
    Effect.flatMap((result) =>
      result._tag === "Failed"
        ? postCloudCode(
            client,
            `${FALLBACK_CLOUDCODE_BASE_URL}/v1internal:loadCodeAssist`,
            accessToken,
            payload,
            LoadCodeAssistResponse,
          )
        : Effect.succeed(result),
    ),
  );
}

function refreshOAuthAccessToken(input: {
  readonly client: HttpClient.HttpClient;
  readonly tokenUri: string;
  readonly clientId: string;
  readonly clientSecret: string | undefined;
  readonly refreshToken: string;
  readonly nowMs: number;
}): Effect.Effect<Option.Option<{ readonly accessToken: string; readonly expiresAtMs: number }>> {
  const params = new URLSearchParams({
    client_id: input.clientId,
    refresh_token: input.refreshToken,
    grant_type: "refresh_token",
  });
  if (input.clientSecret) {
    params.set("client_secret", input.clientSecret);
  }
  const request = HttpClientRequest.post(input.tokenUri).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    HttpClientRequest.bodyText(params.toString(), "application/x-www-form-urlencoded"),
  );
  return input.client.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(OAuthTokenResponse)),
    Effect.map((body) => {
      const accessToken = body.access_token.trim();
      if (!accessToken) return Option.none();
      const expiresInMs =
        typeof body.expires_in === "number" &&
        Number.isFinite(body.expires_in) &&
        body.expires_in > 0
          ? body.expires_in * 1000
          : 3600 * 1000;
      return Option.some({
        accessToken,
        expiresAtMs: input.nowMs + expiresInMs,
      });
    }),
    Effect.orElseSucceed(() => Option.none()),
  );
}

function fetchGoogleUserEmail(
  client: HttpClient.HttpClient,
  accessToken: string,
): Effect.Effect<string | undefined> {
  return client
    .execute(HttpClientRequest.get(USERINFO_URL).pipe(HttpClientRequest.bearerToken(accessToken)))
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(UserInfoResponse)),
      Effect.map((body) => body.email?.trim() || undefined),
      Effect.orElseSucceed(() => undefined),
    );
}

/**
 * Reads Antigravity subscription quota directly from Google's Cloud Code API
 * using the instance's stored OAuth credentials in `antigravity-acp/acp_token.json`.
 * Never spawns the PyInstaller ACP binary.
 */
export const readAntigravityAccount = Effect.fn("readAntigravityAccount")(function* (input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravityAuthMethod;
  readonly cache: AntigravityAccountCache;
}): Effect.fn.Return<
  AntigravityAccountReadResult,
  never,
  Crypto.Crypto | FileSystem.FileSystem | HttpClient.HttpClient | Path.Path
> {
  const now = yield* DateTime.now;
  const nowMs = DateTime.toEpochMillis(now);
  const checkedAt = DateTime.formatIso(now);
  const unsupported: AntigravityAccountReadResult = {
    email: undefined,
    plan: undefined,
    usageLimits: makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" }),
  };
  const probeFailed = (email?: string, plan?: string): AntigravityAccountReadResult => ({
    email,
    plan,
    usageLimits: makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      message: "Antigravity could not read usage limits.",
    }),
  });

  if (!antigravityAuthUsesBrowser(input.authMethod)) {
    return unsupported;
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const client = yield* HttpClient.HttpClient;

  const tokenPath = path.join(input.profileDirectory, "antigravity-acp", "acp_token.json");
  const rawToken = yield* fs.readFileString(tokenPath).pipe(
    Effect.map((contents) => ({ _tag: "Found" as const, contents })),
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed({ _tag: "NotFound" as const })
          : Effect.succeed({ _tag: "Failed" as const }),
    }),
  );
  if (rawToken._tag === "NotFound") {
    return unsupported;
  }
  if (rawToken._tag === "Failed") {
    return probeFailed();
  }

  const tokenFile = yield* Effect.option(decodeAcpTokenFile(rawToken.contents));
  if (Option.isNone(tokenFile)) {
    return probeFailed();
  }
  const clientId = tokenFile.value.client_id?.trim();
  const clientSecret = tokenFile.value.client_secret?.trim() || undefined;
  const refreshToken = tokenFile.value.refresh_token?.trim();
  const tokenUri = tokenFile.value.token_uri?.trim() || DEFAULT_TOKEN_URI;
  const tokenProjectId = tokenFile.value.project_id?.trim() || undefined;
  if (!clientId || !refreshToken || !isAllowedGoogleTokenUri(tokenUri)) {
    return probeFailed();
  }

  const refreshTokenHash = yield* sha256Hex(crypto, refreshToken);
  const existingCache = yield* input.cache.get;
  const cacheMatches =
    existingCache !== null && existingCache.refreshTokenHash === refreshTokenHash;
  const cachedEmail = cacheMatches ? existingCache.email : undefined;
  const cachedPlan = cacheMatches ? existingCache.plan : undefined;
  const cachedProjectId = cacheMatches ? existingCache.projectId : undefined;
  const metadataFresh =
    cacheMatches &&
    existingCache.metadataFetchedAtMs > 0 &&
    nowMs - existingCache.metadataFetchedAtMs < METADATA_CACHE_TTL_MS;

  const obtainAccessToken = (forceRefresh: boolean) =>
    Effect.gen(function* () {
      if (
        !forceRefresh &&
        cacheMatches &&
        existingCache.accessToken &&
        existingCache.accessTokenExpiresAtMs - TOKEN_REFRESH_MARGIN_MS > nowMs
      ) {
        return Option.some({
          accessToken: existingCache.accessToken,
          expiresAtMs: existingCache.accessTokenExpiresAtMs,
          fromCache: true,
        });
      }
      const refreshed = yield* refreshOAuthAccessToken({
        client,
        tokenUri,
        clientId,
        clientSecret,
        refreshToken,
        nowMs,
      });
      return Option.map(refreshed, (value) => ({ ...value, fromCache: false }));
    });

  const fetchQuotaAtBase = (
    baseUrl: string,
    accessToken: string,
    projectId: string | undefined,
  ) => {
    const payload = projectId ? { project: projectId } : {};
    return Effect.all(
      {
        summary: postCloudCode(
          client,
          `${baseUrl}/v1internal:retrieveUserQuotaSummary`,
          accessToken,
          payload,
          AntigravityQuotaSummaryResponse,
        ),
        quota: postCloudCode(
          client,
          `${baseUrl}/v1internal:retrieveUserQuota`,
          accessToken,
          payload,
          AntigravityUserQuotaResponse,
        ),
      },
      { concurrency: "unbounded" },
    );
  };

  const runWithToken = (accessToken: string) =>
    Effect.gen(function* () {
      let projectId = tokenProjectId ?? cachedProjectId;
      let plan = cachedPlan;
      let email = cachedEmail;
      let metadataFetched = metadataFresh;

      const needLoadCodeAssist = !projectId || !metadataFresh || !plan;
      const needUserInfo = !metadataFresh || !email;

      const loadCodeAssistEffect: Effect.Effect<CloudCodeCallResult<
        typeof LoadCodeAssistResponse.Type
      > | null> = needLoadCodeAssist ? loadCodeAssist(client, accessToken) : Effect.succeed(null);

      // If projectId isn't known yet, loadCodeAssist supplies it before we query quota.
      if (!projectId) {
        const [assistResult, fetchedEmail] = yield* Effect.all(
          [
            loadCodeAssistEffect,
            needUserInfo ? fetchGoogleUserEmail(client, accessToken) : Effect.succeed(email),
          ],
          { concurrency: "unbounded" },
        );
        if (assistResult?._tag === "Unauthorized") {
          return { _tag: "Unauthorized" as const };
        }
        if (assistResult?._tag === "Ok") {
          projectId = assistResult.value.cloudaicompanionProject?.trim() || projectId;
          plan =
            assistResult.value.paidTier?.name?.trim() ||
            assistResult.value.currentTier?.name?.trim() ||
            plan;
          metadataFetched = true;
        }
        if (fetchedEmail) {
          email = fetchedEmail;
          metadataFetched = true;
        }

        let primary = yield* fetchQuotaAtBase(PRIMARY_CLOUDCODE_BASE_URL, accessToken, projectId);
        if (primary.summary._tag === "Unauthorized" || primary.quota._tag === "Unauthorized") {
          return { _tag: "Unauthorized" as const };
        }
        if (primary.summary._tag === "Failed" && primary.quota._tag === "Failed") {
          primary = yield* fetchQuotaAtBase(FALLBACK_CLOUDCODE_BASE_URL, accessToken, projectId);
          if (primary.summary._tag === "Unauthorized" || primary.quota._tag === "Unauthorized") {
            return { _tag: "Unauthorized" as const };
          }
        }
        return {
          _tag: "Done" as const,
          summary: primary.summary,
          quota: primary.quota,
          projectId,
          email,
          plan,
          metadataFetched,
        };
      }

      // When projectId is already known, fetch quota + metadata in a single parallel batch.
      const [primaryInitial, assistResult, fetchedEmail] = yield* Effect.all(
        [
          fetchQuotaAtBase(PRIMARY_CLOUDCODE_BASE_URL, accessToken, projectId),
          loadCodeAssistEffect,
          needUserInfo ? fetchGoogleUserEmail(client, accessToken) : Effect.succeed(email),
        ],
        { concurrency: "unbounded" },
      );

      if (
        primaryInitial.summary._tag === "Unauthorized" ||
        primaryInitial.quota._tag === "Unauthorized" ||
        assistResult?._tag === "Unauthorized"
      ) {
        return { _tag: "Unauthorized" as const };
      }

      if (assistResult?._tag === "Ok") {
        projectId = assistResult.value.cloudaicompanionProject?.trim() || projectId;
        plan =
          assistResult.value.paidTier?.name?.trim() ||
          assistResult.value.currentTier?.name?.trim() ||
          plan;
        metadataFetched = true;
      }
      if (fetchedEmail) {
        email = fetchedEmail;
        metadataFetched = true;
      }

      let quotaResult = primaryInitial;
      if (quotaResult.summary._tag === "Failed" && quotaResult.quota._tag === "Failed") {
        quotaResult = yield* fetchQuotaAtBase(FALLBACK_CLOUDCODE_BASE_URL, accessToken, projectId);
        if (
          quotaResult.summary._tag === "Unauthorized" ||
          quotaResult.quota._tag === "Unauthorized"
        ) {
          return { _tag: "Unauthorized" as const };
        }
      }

      return {
        _tag: "Done" as const,
        summary: quotaResult.summary,
        quota: quotaResult.quota,
        projectId,
        email,
        plan,
        metadataFetched,
      };
    });

  return yield* Effect.gen(function* () {
    let tokenOption = yield* obtainAccessToken(false);
    if (Option.isNone(tokenOption)) {
      return probeFailed(cachedEmail, cachedPlan);
    }
    let attempt = yield* runWithToken(tokenOption.value.accessToken);
    if (attempt._tag === "Unauthorized") {
      if (!tokenOption.value.fromCache) {
        yield* input.cache.clear;
        return probeFailed(cachedEmail, cachedPlan);
      }
      // Retry once with a freshly exchanged access token.
      tokenOption = yield* obtainAccessToken(true);
      if (Option.isNone(tokenOption)) {
        yield* input.cache.clear;
        return probeFailed(cachedEmail, cachedPlan);
      }
      attempt = yield* runWithToken(tokenOption.value.accessToken);
    }
    if (attempt._tag !== "Done") {
      yield* input.cache.clear;
      return probeFailed(cachedEmail, cachedPlan);
    }

    yield* input.cache.set({
      refreshTokenHash,
      accessToken: tokenOption.value.accessToken,
      accessTokenExpiresAtMs: tokenOption.value.expiresAtMs,
      email: attempt.email,
      plan: attempt.plan,
      projectId: attempt.projectId,
      metadataFetchedAtMs: attempt.metadataFetched
        ? nowMs
        : cacheMatches
          ? existingCache.metadataFetchedAtMs
          : 0,
    });

    if (attempt.summary._tag !== "Ok" && attempt.quota._tag !== "Ok") {
      return probeFailed(attempt.email, attempt.plan);
    }

    const credentialFingerprint = attempt.projectId
      ? yield* sha256Hex(crypto, `antigravity\0${attempt.projectId}`)
      : undefined;

    return {
      email: attempt.email,
      plan: attempt.plan,
      usageLimits: antigravityQuotaToLimits({
        summary: attempt.summary._tag === "Ok" ? attempt.summary.value : undefined,
        quota: attempt.quota._tag === "Ok" ? attempt.quota.value : undefined,
        checkedAt,
        credentialFingerprint,
      }),
    };
  }).pipe(
    Effect.timeout(REQUEST_TIMEOUT),
    Effect.orElseSucceed(() => probeFailed(cachedEmail, cachedPlan)),
  );
});
