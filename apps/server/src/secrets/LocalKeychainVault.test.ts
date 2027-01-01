import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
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
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as LocalKeychainVault from "./LocalKeychainVault.ts";
import {
  BUILT_IN_SECRET_PROVIDER_DRIVER_LIST,
  secretProviderDefinitions,
} from "./secretProviderDefinitions.ts";
import * as SecretRequests from "./SecretRequests.ts";

const baseLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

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
});
