import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
  antigravityQuotaToLimits,
  makeAntigravityAccountCache,
  readAntigravityAccount,
} from "./antigravityUsageLimits.ts";

const CHECKED_AT = "2026-11-27T12:00:00.000Z";

describe("antigravityQuotaToLimits", () => {
  it("reports only the live Gemini quota and ignores third-party and internal buckets", () => {
    const limits = antigravityQuotaToLimits({
      checkedAt: CHECKED_AT,
      credentialFingerprint: "abc123",
      summary: {
        groups: [
          {
            displayName: "Claude and GPT models",
            buckets: [
              {
                bucketId: "3p-weekly",
                displayName: "Weekly",
                window: "weekly",
                remainingFraction: 0.72,
                resetTime: "2026-12-03T18:00:00Z",
              },
              {
                bucketId: "3p-5h",
                displayName: "5h",
                window: "5h",
                remainingFraction: 0.85,
                resetTime: "2026-11-27T16:30:00Z",
              },
              {
                bucketId: "disabled-bucket",
                displayName: "5h",
                window: "5h",
                remainingFraction: 0,
                disabled: true,
              },
            ],
          },
        ],
      },
      quota: {
        buckets: [
          {
            modelId: "tab_flash_lite_preview",
            remainingFraction: 0.1,
            resetTime: "2026-11-27T13:00:00Z",
          },
          {
            modelId: "chat_internal",
            remainingFraction: 0.05,
            resetTime: "2026-11-27T13:00:00Z",
          },
          {
            modelId: "gemini-3.1-pro-high",
            remainingFraction: 0.917,
            resetTime: "2026-11-27T15:53:08Z",
          },
          {
            modelId: "gemini-3.1-flash-low",
            remainingFraction: 0.95,
            resetTime: "2026-11-27T17:00:00Z",
          },
          {
            modelId: "claude-sonnet-4-6",
            remainingFraction: 0.5,
            resetTime: "2026-11-27T15:00:00Z",
          },
        ],
      },
    });

    expect(limits.credentialFingerprint).toBe("abc123");
    expect(limits.windows).toEqual([
      {
        id: "gemini_5h",
        kind: "session",
        label: "Session · Gemini",
        windowDurationMins: 300,
        usedPercent: expect.closeTo(8.3, 5),
        resetsAt: "2026-11-27T15:53:08.000Z",
      },
    ]);
  });

  it("reports the Gemini weekly and 5-hour limits from the summary without a per-model duplicate", () => {
    const limits = antigravityQuotaToLimits({
      checkedAt: CHECKED_AT,
      summary: {
        groups: [
          {
            displayName: "Gemini Models",
            buckets: [
              {
                bucketId: "gemini-weekly",
                displayName: "Weekly Limit Remaining",
                window: "weekly",
                remainingFraction: 0.92,
                resetTime: "2026-12-04T10:53:08Z",
              },
              {
                bucketId: "gemini-5h",
                displayName: "Five Hour Limit Remaining",
                window: "5h",
                remainingFraction: 0.6,
                resetTime: "2026-11-27T16:00:00Z",
              },
            ],
          },
          {
            displayName: "Claude and GPT models",
            buckets: [
              {
                bucketId: "3p-weekly",
                displayName: "Weekly Limit Remaining",
                window: "weekly",
                remainingFraction: 0.1,
              },
            ],
          },
        ],
      },
      quota: {
        buckets: [
          {
            modelId: "gemini-3.1-pro-high",
            remainingFraction: 0.5,
            resetTime: "2026-11-27T15:00:00Z",
          },
        ],
      },
    });

    expect(limits.windows).toEqual([
      {
        id: "gemini_5h",
        kind: "session",
        label: "Session · Gemini",
        windowDurationMins: 300,
        usedPercent: expect.closeTo(40, 5),
        resetsAt: "2026-11-27T16:00:00.000Z",
      },
      {
        id: "gemini_weekly",
        kind: "weekly",
        label: "Weekly · Gemini",
        windowDurationMins: 10080,
        usedPercent: expect.closeTo(8, 5),
        resetsAt: "2026-12-04T10:53:08.000Z",
      },
    ]);
  });

  it("ignores third-party per-model buckets when summary is absent", () => {
    const limits = antigravityQuotaToLimits({
      checkedAt: CHECKED_AT,
      summary: undefined,
      quota: {
        buckets: [
          {
            modelId: "gemini-3.1-pro-high",
            remainingFraction: 0.8,
            resetTime: "2026-11-27T16:00:00Z",
          },
          {
            modelId: "claude-opus-4-6",
            remainingFraction: 0.4,
            resetTime: "2026-11-27T15:30:00Z",
          },
        ],
      },
    });

    expect(limits.windows).toEqual([
      {
        id: "gemini_5h",
        kind: "session",
        label: "Session · Gemini",
        windowDurationMins: 300,
        usedPercent: expect.closeTo(20, 5),
        resetsAt: "2026-11-27T16:00:00.000Z",
      },
    ]);
  });
});

it.layer(NodeServices.layer)("readAntigravityAccount", (it) => {
  const writeToken = (profileDirectory: string, payload: Record<string, unknown>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = path.join(profileDirectory, "antigravity-acp");
      yield* fs.makeDirectory(dir, { recursive: true });
      yield* fs.writeFileString(path.join(dir, "acp_token.json"), JSON.stringify(payload));
    });

  it.effect("returns unsupported without HTTP calls for non-OAuth methods or missing token", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profileDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-antigravity-usage-",
        });
        const cache = yield* makeAntigravityAccountCache();
        const client = HttpClient.make(() => Effect.die("must not issue HTTP requests"));

        const apiKeyResult = yield* readAntigravityAccount({
          profileDirectory,
          authMethod: "gemini-api-key",
          cache,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        expect(apiKeyResult.usageLimits.unavailable?.reason).toBe("unsupported");

        const missingTokenResult = yield* readAntigravityAccount({
          profileDirectory,
          authMethod: "oauth-personal",
          cache,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        expect(missingTokenResult.usageLimits.unavailable?.reason).toBe("unsupported");
      }),
    ),
  );

  it.effect("rejects non-Google token_uri without issuing HTTP requests", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profileDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-antigravity-usage-",
        });
        yield* writeToken(profileDirectory, {
          client_id: "cid",
          client_secret: "csecret",
          refresh_token: "rtok",
          token_uri: "https://evil.example/token",
          project_id: "proj-1",
        });
        const cache = yield* makeAntigravityAccountCache();
        const client = HttpClient.make(() => Effect.die("must not send credentials off-origin"));

        const result = yield* readAntigravityAccount({
          profileDirectory,
          authMethod: "oauth-personal",
          cache,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        expect(result.usageLimits.unavailable?.reason).toBe("probeFailed");
      }),
    ),
  );

  it.effect("exchanges OAuth token, reads daily endpoint, caches token, and refreshes on 401", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(CHECKED_AT));
        const fs = yield* FileSystem.FileSystem;
        const profileDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-antigravity-usage-",
        });
        yield* writeToken(profileDirectory, {
          client_id: "cid",
          client_secret: "csecret",
          refresh_token: "rtok-1",
          token_uri: "https://oauth2.googleapis.com/token",
          project_id: "proj-123",
        });
        const cache = yield* makeAntigravityAccountCache();
        let tokenRefreshCount = 0;
        let rejectFirstCachedToken = false;
        const requestedUrls: string[] = [];

        const client = HttpClient.make((request) => {
          requestedUrls.push(request.url);
          if (request.url === "https://oauth2.googleapis.com/token") {
            tokenRefreshCount += 1;
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  access_token: `access-${tokenRefreshCount}`,
                  expires_in: 3600,
                }),
              ),
            );
          }
          if (
            rejectFirstCachedToken &&
            request.headers.authorization === "Bearer access-1" &&
            request.url.startsWith("https://daily-cloudcode-pa.googleapis.com/")
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("unauthorized", { status: 401 })),
            );
          }
          if (request.url === "https://www.googleapis.com/oauth2/v2/userinfo") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, Response.json({ email: "dev@example.com" })),
            );
          }
          if (
            request.url === "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  cloudaicompanionProject: "proj-123",
                  paidTier: { id: "ultra", name: "Google AI Ultra" },
                }),
              ),
            );
          }
          if (
            request.url ===
            "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  groups: [
                    {
                      displayName: "Claude and GPT models",
                      buckets: [
                        {
                          bucketId: "3p-weekly",
                          window: "weekly",
                          remainingFraction: 0.9,
                          resetTime: "2026-12-03T18:00:00Z",
                        },
                      ],
                    },
                  ],
                }),
              ),
            );
          }
          if (
            request.url === "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  buckets: [
                    {
                      modelId: "gemini-3.1-pro-high",
                      remainingFraction: 0.85,
                      resetTime: "2026-11-27T16:00:00Z",
                    },
                  ],
                }),
              ),
            );
          }
          return Effect.die(`Unexpected URL: ${request.url}`);
        });

        const first = yield* readAntigravityAccount({
          profileDirectory,
          authMethod: "oauth-personal",
          cache,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        expect(first.email).toBe("dev@example.com");
        expect(first.plan).toBe("Google AI Ultra");
        expect(first.usageLimits.credentialFingerprint).toMatch(/^[a-f0-9]{64}$/);
        expect(first.usageLimits.windows.map((w) => [w.id, Math.round(w.usedPercent)])).toEqual([
          ["gemini_5h", 15],
        ]);
        expect(tokenRefreshCount).toBe(1);

        // Second call within TTL reuses cached access token and skips userinfo/loadCodeAssist.
        requestedUrls.length = 0;
        const second = yield* readAntigravityAccount({
          profileDirectory,
          authMethod: "oauth-personal",
          cache,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        expect(second.email).toBe("dev@example.com");
        expect(second.plan).toBe("Google AI Ultra");
        expect(tokenRefreshCount).toBe(1);
        expect(requestedUrls.some((url) => url.includes("userinfo"))).toBe(false);
        expect(requestedUrls.some((url) => url.includes("loadCodeAssist"))).toBe(false);

        // When the cached token starts returning 401, refreshes once and succeeds.
        rejectFirstCachedToken = true;
        const third = yield* readAntigravityAccount({
          profileDirectory,
          authMethod: "oauth-personal",
          cache,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        expect(tokenRefreshCount).toBe(2);
        expect(third.usageLimits.unavailable).toBeUndefined();
        expect(third.usageLimits.windows).toHaveLength(1);
      }),
    ),
  );

  it.effect("falls back to cloudcode-pa.googleapis.com when daily endpoint fails", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(CHECKED_AT));
        const fs = yield* FileSystem.FileSystem;
        const profileDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-antigravity-usage-",
        });
        yield* writeToken(profileDirectory, {
          client_id: "cid",
          refresh_token: "rtok-2",
        });
        const cache = yield* makeAntigravityAccountCache();

        const client = HttpClient.make((request) => {
          if (request.url === "https://oauth2.googleapis.com/token") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({ access_token: "tok", expires_in: 3600 }),
              ),
            );
          }
          if (request.url.startsWith("https://daily-cloudcode-pa.googleapis.com/")) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("unavailable", { status: 503 })),
            );
          }
          if (request.url === "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  cloudaicompanionProject: "enterprise-proj",
                  currentTier: { name: "Antigravity Enterprise" },
                }),
              ),
            );
          }
          if (
            request.url ===
            "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary"
          ) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, Response.json({ groups: [] })),
            );
          }
          if (request.url === "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota") {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  buckets: [{ modelId: "gemini-3.1-pro", remainingFraction: 0.75 }],
                }),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 })),
          );
        });

        const result = yield* readAntigravityAccount({
          profileDirectory,
          authMethod: "oauth-business",
          cache,
        }).pipe(Effect.provideService(HttpClient.HttpClient, client));
        expect(result.plan).toBe("Antigravity Enterprise");
        expect(result.usageLimits.credentialFingerprint).toMatch(/^[a-f0-9]{64}$/);
        expect(result.usageLimits.windows).toEqual([
          {
            id: "gemini_5h",
            kind: "session",
            label: "Session · Gemini",
            windowDurationMins: 300,
            usedPercent: 25,
          },
        ]);
      }),
    ),
  );
});
