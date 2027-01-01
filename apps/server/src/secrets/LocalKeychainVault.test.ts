// oxlint-disable effecttsgo/node-builtin-import -- End-to-end vault bridge tests run a real loopback node:http RPC server with timing-safe Bearer auth.

import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  SecretProviderId,
  SecretProviderKind,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  createDesktopVaultSafeStorageBridge,
  DESKTOP_CUA_BRIDGE_TOKEN_ENV,
  DESKTOP_CUA_BRIDGE_URL_ENV,
} from "../cua/DesktopCuaClient.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as LocalKeychainVault from "./LocalKeychainVault.ts";
import {
  BUILT_IN_SECRET_PROVIDER_DRIVER_LIST,
  secretProviderDefinitions,
} from "./secretProviderDefinitions.ts";
import * as SecretRequests from "./SecretRequests.ts";

const baseLayer = Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer);

interface MockDesktopVaultBridgeHandle {
  readonly url: string;
  readonly token: string;
  readonly setAvailable: (available: boolean) => void;
  readonly getEncryptCalls: () => number;
  readonly getDecryptCalls: () => number;
  readonly getAuthVerifiedCount: () => number;
  readonly close: () => Promise<void>;
}

/**
 * Live loopback Desktop CUA bridge server implementing the exact `DesktopCuaBridgeServer`
 * `/rpc` protocol (`Origin` 403, timing-safe Bearer 401, `vaultEncrypt` / `vaultDecrypt`)
 * backed by an in-memory mock `ElectronSafeStorage` (AES-256-GCM under an OS master key).
 */
function startMockDesktopVaultBridgeServer(): Promise<MockDesktopVaultBridgeHandle> {
  const token = NodeCrypto.randomBytes(32).toString("hex");
  const osMasterKey = NodeCrypto.randomBytes(32);
  let available = true;
  let encryptCalls = 0;
  let decryptCalls = 0;
  let authVerifiedCount = 0;

  const verifyAuth = (header: string | undefined): boolean => {
    if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
    const provided = Buffer.from(header.slice("Bearer ".length), "utf8");
    const expected = Buffer.from(token, "utf8");
    if (provided.byteLength !== expected.byteLength) {
      NodeCrypto.timingSafeEqual(expected, expected);
      return false;
    }
    return NodeCrypto.timingSafeEqual(provided, expected);
  };

  const encryptWithMockSafeStorage = (plaintext: string): Uint8Array => {
    encryptCalls += 1;
    const iv = NodeCrypto.randomBytes(12);
    const cipher = NodeCrypto.createCipheriv("aes-256-gcm", osMasterKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Uint8Array.from(Buffer.concat([iv, authTag, encrypted]));
  };

  const decryptWithMockSafeStorage = (ciphertext: Uint8Array): string => {
    decryptCalls += 1;
    const buf = Buffer.from(ciphertext);
    const iv = buf.subarray(0, 12);
    const authTag = buf.subarray(12, 28);
    const payload = buf.subarray(28);
    const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", osMasterKey, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(payload), decipher.final()]).toString("utf8");
  };

  return new Promise((resolve, reject) => {
    const server = NodeHttp.createServer((req, res) => {
      const sendJson = (status: number, body: unknown) => {
        const serialized = Buffer.from(JSON.stringify(body), "utf8");
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": String(serialized.byteLength),
          "Cache-Control": "no-store",
        });
        res.end(serialized);
      };

      if (req.headers.origin !== undefined) {
        sendJson(403, { ok: false, error: "Origin forbidden" });
        return;
      }
      if (!verifyAuth(req.headers.authorization)) {
        sendJson(401, { ok: false, error: "Unauthorized" });
        return;
      }
      authVerifiedCount += 1;

      if ((req.url ?? "/").split("?")[0] !== "/rpc") {
        sendJson(404, { ok: false, error: "Not found" });
        return;
      }
      if (req.method !== "POST") {
        sendJson(405, { ok: false, error: "Method not allowed" });
        return;
      }

      const chunks: Array<Buffer> = [];
      req.on("data", (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
      });
      req.on("end", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            readonly method?: string;
            readonly params?: Record<string, unknown>;
          };
          const params = parsed.params ?? {};

          if (parsed.method === "vaultEncrypt") {
            const plaintextBase64 = params.plaintextBase64;
            if (typeof plaintextBase64 !== "string" || plaintextBase64.length === 0) {
              sendJson(400, { ok: false, error: "Missing plaintextBase64" });
              return;
            }
            if (!available) {
              sendJson(503, {
                ok: false,
                error: "Electron safeStorage encryption is not available",
              });
              return;
            }
            const encrypted = encryptWithMockSafeStorage(plaintextBase64);
            sendJson(200, {
              ok: true,
              result: { ciphertextBase64: Buffer.from(encrypted).toString("base64") },
            });
            return;
          }

          if (parsed.method === "vaultDecrypt") {
            const ciphertextBase64 = params.ciphertextBase64;
            if (typeof ciphertextBase64 !== "string" || ciphertextBase64.length === 0) {
              sendJson(400, { ok: false, error: "Missing ciphertextBase64" });
              return;
            }
            if (!available) {
              sendJson(503, {
                ok: false,
                error: "Electron safeStorage encryption is not available",
              });
              return;
            }
            const plaintextBase64 = decryptWithMockSafeStorage(
              Buffer.from(ciphertextBase64, "base64"),
            );
            sendJson(200, { ok: true, result: { plaintextBase64 } });
            return;
          }

          sendJson(400, { ok: false, error: `Unknown method "${String(parsed.method)}"` });
        } catch {
          sendJson(500, { ok: false, error: "Vault bridge RPC failed" });
        }
      });
    });

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        reject(new Error("Expected TCP address"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        token,
        setAvailable: (next) => {
          available = next;
        },
        getEncryptCalls: () => encryptCalls,
        getDecryptCalls: () => decryptCalls,
        getAuthVerifiedCount: () => authVerifiedCount,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

describe("LocalKeychainVault", () => {
  it.effect(
    "stores AES-256-GCM envelopes on disk, lists metadata only, and reads sealed values via SecretResolver",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vaultDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-keychain-vault-",
        });

        const vault = yield* LocalKeychainVault.makeLocalKeychainVault({ vaultDir });
        const loginMeta = yield* vault.put({
          id: "acme-staging",
          label: "Acme Staging Login",
          kind: "login",
          originHint: "https://staging.acme.test",
          fields: {
            username: "qa-bot@acme.test",
            password: "super-secret-password-999",
          },
        });
        const cardMeta = yield* vault.put({
          id: "corp-card",
          label: "Corporate Visa",
          kind: "card",
          originHint: "https://checkout.stripe.test",
          last4: "4242",
          fields: {
            number: "4242424242424242",
            cvc: "847",
          },
        });
        const otpMeta = yield* vault.put({
          id: "staging-otp",
          label: "Staging MFA",
          kind: "otp",
          value: "482910",
        });

        expect(loginMeta).toMatchObject({
          id: "acme-staging",
          label: "Acme Staging Login",
          kind: "login",
          originHint: "https://staging.acme.test",
          fieldNames: ["password", "username"],
        });
        expect(cardMeta).toMatchObject({
          id: "corp-card",
          label: "Corporate Visa",
          kind: "card",
          last4: "4242",
          fieldNames: ["cvc", "number"],
        });
        expect(otpMeta).toMatchObject({
          id: "staging-otp",
          label: "Staging MFA",
          kind: "otp",
        });

        // Metadata-only listing NEVER exposes raw secret values.
        const listed = yield* vault.list;
        const listedJson = JSON.stringify(listed);
        expect(listed).toHaveLength(3);
        expect(listedJson).not.toContain("super-secret-password-999");
        expect(listedJson).not.toContain("4242424242424242");
        expect(listedJson).not.toContain("847");
        expect(listedJson).not.toContain("482910");
        expect(listedJson).not.toContain("qa-bot@acme.test");

        // On-disk envelope file contains ZERO plaintext secret bytes and uses AES-256-GCM.
        const rawEntry = yield* fileSystem.readFileString(
          path.join(vaultDir, "entries", "acme-staging.json"),
        );
        expect(rawEntry).toContain('"alg":"aes-256-gcm"');
        expect(rawEntry).not.toContain("super-secret-password-999");
        expect(rawEntry).not.toContain("qa-bot@acme.test");

        // Sealed read through SecretResolver + built-in driver list (keeping 1Password untouched).
        expect(secretProviderDefinitions.find("one_password")).toBeDefined();
        expect(secretProviderDefinitions.find("keychain")).toBeDefined();
        expect(BUILT_IN_SECRET_PROVIDER_DRIVER_LIST.map((d) => d.kind)).toEqual([
          SecretProviderKind.make("one_password"),
          SecretProviderKind.make("keychain"),
          SecretProviderKind.make("stripe_link"),
        ]);

        const providerId = SecretProviderId.make("local-keychain");
        const resolverLayer = SecretResolver.layer({
          drivers: BUILT_IN_SECRET_PROVIDER_DRIVER_LIST,
          secretProviders: Effect.succeed({
            [providerId]: {
              kind: LocalKeychainVault.KEYCHAIN_PROVIDER_KIND,
              label: "Local Keychain",
              config: { vaultDir },
            },
          }),
        }).pipe(Layer.provide(baseLayer));

        const resolved = yield* Effect.gen(function* () {
          const resolver = yield* SecretResolver.SecretResolver;
          return yield* resolver.read([
            { provider: providerId, reference: "keychain://acme-staging/password" },
            { provider: providerId, reference: "keychain://corp-card/cvc" },
            { provider: providerId, reference: "keychain://staging-otp" },
            { provider: providerId, reference: "keychain://does-not-exist" },
          ]);
        }).pipe(Effect.provide(resolverLayer));

        expect(resolved).toEqual(["super-secret-password-999", "847", "482910", undefined]);

        // Tampering with metadata kind breaks AAD verification and refuses decryption.
        const tampered = rawEntry.replace('"kind":"login"', '"kind":"secret"');
        yield* fileSystem.writeFileString(
          path.join(vaultDir, "entries", "acme-staging.json"),
          tampered,
        );
        const afterTamper = yield* vault
          .readSecret("keychain://acme-staging/password")
          .pipe(Effect.result);
        expect(afterTamper._tag).toBe("Failure");
      }).pipe(Effect.scoped, Effect.provide(baseLayer)),
  );

  it.effect(
    "supports ElectronSafeStorage bridge and KEK callback protectors and resolves into one-use SecretRef via SecretRequests",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const random = yield* SecureRandom.SecureRandom;
        const vaultDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-keychain-safe-storage-",
        });

        // Simulate ElectronSafeStorage XOR-tagged wrapping.
        const safeStorage: LocalKeychainVault.SafeStorageBridge = {
          isEncryptionAvailable: Effect.succeed(true),
          encryptString: (value) => Effect.succeed(Buffer.from(`os-keychain:${value}`, "utf8")),
          decryptString: (bytes) => {
            const text = Buffer.from(bytes).toString("utf8");
            return text.startsWith("os-keychain:")
              ? Effect.succeed(text.slice("os-keychain:".length))
              : Effect.fail(
                  new LocalKeychainVault.LocalKeychainVaultError({
                    operation: "decrypt",
                    message: "bad blob",
                  }),
                );
          },
        };
        const safeProtector = LocalKeychainVault.makeSafeStorageKeyProtector(
          safeStorage,
          "os-keychain",
        );

        const vault = yield* LocalKeychainVault.makeLocalKeychainVault({
          vaultDir,
          protector: safeProtector,
        });
        yield* vault.put({
          id: "stripe-key",
          label: "Stripe Checkout Secret",
          kind: "secret",
          value: "sk_live_keychain_sealed_value_77",
        });

        // Also test custom 32-byte KEK callback protector in a second vault.
        const kekVaultDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-keychain-kek-",
        });
        const staticKek = yield* random.randomBytes(32);
        const kekProtector = LocalKeychainVault.makeKekCallbackKeyProtector(
          () => staticKek,
          random,
        );
        const kekVault = yield* LocalKeychainVault.makeLocalKeychainVault({
          vaultDir: kekVaultDir,
          protector: kekProtector,
        });
        yield* kekVault.put({
          id: "api-token",
          label: "API Token",
          kind: "secret",
          value: "tok_kek_protected_123",
        });
        assert.equal(
          Option.getOrUndefined(yield* kekVault.readSecret("keychain://api-token")),
          "tok_kek_protected_123",
        );

        // Answer a SecretRequest using a keychain:// reference and verify one-use SecretRef consumption.
        const providerId = SecretProviderId.make("os-keychain");
        const threadId = ThreadId.make("thread-keychain-1");
        const turnItemId = TurnItemId.make("turn-item-keychain-1");
        const projectId = ProjectId.make("project-keychain-1");
        const stored = new Map<string, Uint8Array>();
        let secretStatus: "pending" | "saved" | "declined" | "cancelled" = "pending";

        const secretRequestsLayer = SecretRequests.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              baseLayer,
              SecretResolver.layer({
                drivers: [LocalKeychainVault.makeKeychainVaultDriver({ protector: safeProtector })],
                secretProviders: Effect.succeed({
                  [providerId]: {
                    kind: LocalKeychainVault.KEYCHAIN_PROVIDER_KIND,
                    label: "OS Keychain",
                    config: { vaultDir },
                  },
                }),
              }).pipe(Layer.provide(baseLayer)),
              Layer.succeed(
                ServerSecretStore.ServerSecretStore,
                ServerSecretStore.ServerSecretStore.of({
                  get: (name) => Effect.succeed(Option.fromNullishOr(stored.get(name))),
                  set: (name, value) => Effect.sync(() => void stored.set(name, value)),
                  create: (name, value) =>
                    stored.has(name)
                      ? Effect.fail(
                          new ServerSecretStore.SecretStorePersistError({
                            resource: name,
                            cause: new PlatformError.PlatformError(
                              new PlatformError.SystemError({
                                _tag: "AlreadyExists",
                                module: "FileSystem",
                                method: "open",
                              }),
                            ),
                          } as never),
                        )
                      : Effect.sync(() => void stored.set(name, value)),
                  getOrCreateRandom: (name, bytes) =>
                    Effect.sync(() => {
                      const existing = stored.get(name);
                      if (existing) return existing;
                      const value = new Uint8Array(bytes).fill(9);
                      stored.set(name, value);
                      return value;
                    }),
                  remove: (name) => Effect.sync(() => void stored.delete(name)),
                }),
              ),
              Layer.succeed(
                ThreadManagementService.ThreadManagementService,
                ThreadManagementService.ThreadManagementService.of({
                  getThreadRecords: () =>
                    Effect.succeed({
                      thread: { projectId },
                      runs: [{ id: "run-1", status: "running" }],
                      turnItems: [
                        {
                          id: turnItemId,
                          threadId,
                          runId: "run-1",
                          nodeId: "node-1",
                          type: "secret_request",
                          label: "Stripe Checkout Secret",
                          reason: "Autofill checkout form",
                          secretStatus,
                        },
                      ],
                    } as never),
                  dispatch: (command: {
                    readonly type: string;
                    readonly secretStatus?: typeof secretStatus;
                  }) =>
                    Effect.sync(() => {
                      if (command.type === "secret_request.record" && command.secretStatus) {
                        secretStatus = command.secretStatus;
                      }
                      return {} as never;
                    }),
                } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
              ),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const requests = yield* SecretRequests.SecretRequests;
          yield* requests.answer({
            threadId,
            turnItemId,
            answer: {
              type: "reference",
              reference: {
                provider: providerId,
                reference: LocalKeychainVault.formatKeychainReference("stripe-key"),
              },
            },
          });
          const ref = Option.getOrThrow(yield* requests.savedRef({ threadId, turnItemId }));
          expect(ref.startsWith("secret-ref:")).toBe(true);
          expect(yield* requests.consume({ ref, projectId })).toBe(
            "sk_live_keychain_sealed_value_77",
          );
          const second = yield* requests.consume({ ref, projectId }).pipe(Effect.flip);
          expect(second.reason).toBe("ref_unavailable");
        }).pipe(Effect.provide(secretRequestsLayer));
      }).pipe(Effect.scoped, Effect.provide(baseLayer)),
  );

  it.effect(
    "wraps and unwraps DEKs end-to-end via live Desktop safeStorage bridge, auto-prefers Desktop bridge from HostProcess.Environment, and falls back to local KEK when headless",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const bridgeServer = yield* Effect.acquireRelease(
          Effect.promise(() => startMockDesktopVaultBridgeServer()),
          (srv) => Effect.promise(() => srv.close()),
        );

        // 1. Direct createDesktopVaultSafeStorageBridge -> LocalKeychainVault put/readSecret
        const explicitVaultDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-keychain-desktop-bridge-",
        });
        const safeStorageBridge = createDesktopVaultSafeStorageBridge({
          url: bridgeServer.url,
          token: bridgeServer.token,
        });
        const bridgeProtector = LocalKeychainVault.makeSafeStorageKeyProtector(
          safeStorageBridge,
          "safe-storage",
        );
        const explicitVault = yield* LocalKeychainVault.makeLocalKeychainVault({
          vaultDir: explicitVaultDir,
          protector: bridgeProtector,
        });

        yield* explicitVault.put({
          id: "desktop-prod-login",
          label: "Desktop Prod Login",
          kind: "login",
          originHint: "https://console.acme.test",
          fields: {
            username: "ops@acme.test",
            password: "ultra-secret-desktop-bridge-pw!",
          },
        });

        expect(bridgeServer.getEncryptCalls()).toBe(1);
        expect(bridgeServer.getAuthVerifiedCount()).toBeGreaterThanOrEqual(1);

        // On-disk envelope uses safe-storage backend, contains ZERO plaintext, and never writes .vault-kek.bin
        const explicitEntryRaw = yield* fileSystem.readFileString(
          path.join(explicitVaultDir, "entries", "desktop-prod-login.json"),
        );
        expect(explicitEntryRaw).toContain('"alg":"aes-256-gcm"');
        expect(explicitEntryRaw).toContain('"backend":"safe-storage"');
        expect(explicitEntryRaw).not.toContain("ultra-secret-desktop-bridge-pw!");
        expect(explicitEntryRaw).not.toContain("ops@acme.test");
        expect(yield* fileSystem.exists(path.join(explicitVaultDir, ".vault-kek.bin"))).toBe(false);

        const decryptedPassword = yield* explicitVault.readSecret(
          "keychain://desktop-prod-login/password",
        );
        expect(Option.getOrUndefined(decryptedPassword)).toBe("ultra-secret-desktop-bridge-pw!");
        expect(bridgeServer.getDecryptCalls()).toBe(1);

        // Custom fetchImpl path also works identically over the authenticated /rpc endpoint
        let fetchCalled = 0;
        const fetchBackedBridge = createDesktopVaultSafeStorageBridge({
          url: bridgeServer.url,
          token: bridgeServer.token,
          fetchImpl: (input, init) =>
            new Promise((resolve, reject) => {
              fetchCalled += 1;
              const req = NodeHttp.request(
                input,
                {
                  method: init?.method ?? "POST",
                  headers: init?.headers,
                },
                (res) => {
                  const chunks: Array<Buffer> = [];
                  res.on("data", (chunk: Buffer | string) => {
                    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
                  });
                  res.on("end", () => {
                    const status = res.statusCode ?? 0;
                    const body = Buffer.concat(chunks).toString("utf8");
                    resolve({
                      ok: status >= 200 && status < 300,
                      status,
                      text: async () => body,
                    });
                  });
                },
              );
              req.on("error", reject);
              req.end(init?.body);
            }),
        });
        const fetchVault = yield* LocalKeychainVault.makeLocalKeychainVault({
          vaultDir: explicitVaultDir,
          protector: LocalKeychainVault.makeSafeStorageKeyProtector(
            fetchBackedBridge,
            "safe-storage",
          ),
        });
        expect(
          Option.getOrUndefined(
            yield* fetchVault.readSecret("keychain://desktop-prod-login/username"),
          ),
        ).toBe("ops@acme.test");
        expect(fetchCalled).toBe(1);

        // Non-loopback bridge URL is refused unconditionally
        expect(() =>
          createDesktopVaultSafeStorageBridge({
            url: "https://evil.example.com:8443",
            token: bridgeServer.token,
          }),
        ).toThrow(/loopback/iu);

        // Unauthorized Bearer token fails cleanly
        const wrongTokenVault = yield* LocalKeychainVault.makeLocalKeychainVault({
          vaultDir: explicitVaultDir,
          protector: LocalKeychainVault.makeSafeStorageKeyProtector(
            createDesktopVaultSafeStorageBridge({
              url: bridgeServer.url,
              token: "0".repeat(bridgeServer.token.length),
            }),
          ),
        });
        const wrongTokenRead = yield* wrongTokenVault
          .readSecret("keychain://desktop-prod-login/password")
          .pipe(Effect.result);
        expect(wrongTokenRead._tag).toBe("Failure");

        // Unavailable ElectronSafeStorage refuses cleanly without falling back or leaking
        bridgeServer.setAvailable(false);
        const unavailableRead = yield* explicitVault
          .readSecret("keychain://desktop-prod-login/password")
          .pipe(Effect.result);
        expect(unavailableRead._tag).toBe("Failure");
        bridgeServer.setAvailable(true);

        // 2. Automatic preference via HostProcess.Environment (T3_DESKTOP_CUA_BRIDGE_URL + TOKEN)
        const autoVaultDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-keychain-auto-desktop-",
        });
        const encryptCallsBeforeAuto = bridgeServer.getEncryptCalls();
        const decryptCallsBeforeAuto = bridgeServer.getDecryptCalls();

        const desktopEnv = {
          [DESKTOP_CUA_BRIDGE_URL_ENV]: bridgeServer.url,
          [DESKTOP_CUA_BRIDGE_TOKEN_ENV]: bridgeServer.token,
        };

        const autoResolved = yield* Effect.gen(function* () {
          const autoVault = yield* LocalKeychainVault.makeLocalKeychainVault({
            vaultDir: autoVaultDir,
          });
          yield* autoVault.put({
            id: "auto-api-key",
            label: "Auto Desktop Key",
            kind: "secret",
            value: "sk_live_auto_desktop_safe_storage_999",
          });
          return Option.getOrUndefined(yield* autoVault.readSecret("keychain://auto-api-key"));
        }).pipe(Effect.provideService(HostProcess.Environment, desktopEnv));

        expect(autoResolved).toBe("sk_live_auto_desktop_safe_storage_999");
        expect(bridgeServer.getEncryptCalls()).toBe(encryptCallsBeforeAuto + 1);
        expect(bridgeServer.getDecryptCalls()).toBe(decryptCallsBeforeAuto + 1);

        const autoEntryRaw = yield* fileSystem.readFileString(
          path.join(autoVaultDir, "entries", "auto-api-key.json"),
        );
        expect(autoEntryRaw).toContain('"backend":"safe-storage"');
        expect(autoEntryRaw).not.toContain("sk_live_auto_desktop_safe_storage_999");
        expect(yield* fileSystem.exists(path.join(autoVaultDir, ".vault-kek.bin"))).toBe(false);

        // Built-in SecretResolver driver also automatically resolves via the Desktop bridge env
        const providerId = SecretProviderId.make("auto-desktop-keychain");
        const autoResolverLayer = SecretResolver.layer({
          drivers: [LocalKeychainVault.driver],
          secretProviders: Effect.succeed({
            [providerId]: {
              kind: LocalKeychainVault.KEYCHAIN_PROVIDER_KIND,
              label: "Auto Desktop Keychain",
              config: { vaultDir: autoVaultDir },
            },
          }),
        }).pipe(Layer.provide(baseLayer));

        const driverResolved = yield* Effect.gen(function* () {
          const resolver = yield* SecretResolver.SecretResolver;
          return yield* resolver.read([
            { provider: providerId, reference: "keychain://auto-api-key" },
          ]);
        }).pipe(
          Effect.provide(autoResolverLayer),
          Effect.provideService(HostProcess.Environment, desktopEnv),
        );
        expect(driverResolved).toEqual(["sk_live_auto_desktop_safe_storage_999"]);

        // 3. Headless fallback to local KEK keyfile when bridge env vars are absent
        const headlessVaultDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-keychain-headless-",
        });
        const encryptCallsBeforeHeadless = bridgeServer.getEncryptCalls();
        const decryptCallsBeforeHeadless = bridgeServer.getDecryptCalls();

        const headlessResolved = yield* Effect.gen(function* () {
          const headlessVault = yield* LocalKeychainVault.makeLocalKeychainVault({
            vaultDir: headlessVaultDir,
          });
          yield* headlessVault.put({
            id: "headless-token",
            label: "Headless Token",
            kind: "secret",
            value: "tok_headless_fallback_456",
          });
          return Option.getOrUndefined(
            yield* headlessVault.readSecret("keychain://headless-token"),
          );
        }).pipe(Effect.provideService(HostProcess.Environment, {}));

        expect(headlessResolved).toBe("tok_headless_fallback_456");
        expect(bridgeServer.getEncryptCalls()).toBe(encryptCallsBeforeHeadless);
        expect(bridgeServer.getDecryptCalls()).toBe(decryptCallsBeforeHeadless);
        const headlessEntryRaw = yield* fileSystem.readFileString(
          path.join(headlessVaultDir, "entries", "headless-token.json"),
        );
        expect(headlessEntryRaw).toContain('"backend":"local-keyfile"');
        expect(headlessEntryRaw).not.toContain("tok_headless_fallback_456");
      }).pipe(Effect.scoped, Effect.provide(baseLayer)),
  );
});
