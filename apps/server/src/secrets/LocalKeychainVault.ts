import {
  KEYCHAIN_SECRET_PROVIDER_KIND,
  KeychainSecretProviderConfig,
  KeychainVaultEntryId,
  KeychainVaultEntryKind,
  KeychainVaultEntryMetadata,
  SecretProviderKind,
} from "@t3tools/contracts";
import { defineSecretProviderDriver } from "@t3tools/secret-provider-core/server/driver";
import { defineSecretProvider } from "@t3tools/secret-provider-core/shared/definition";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import {
  createDesktopVaultSafeStorageBridge,
  resolveDesktopCuaBridgeConfigFromEnv,
} from "../cua/DesktopCuaClient.ts";

const KEYCHAIN_REFERENCE_PREFIX = "keychain://";
const MAX_REFERENCE_LENGTH = 1024;
const ENTRY_ID_SOURCE = String.raw`[A-Za-z0-9][A-Za-z0-9._-]{0,127}`;
const FIELD_NAME_SOURCE = String.raw`[A-Za-z0-9._-]{1,64}`;
const KEYCHAIN_REFERENCE_PATTERN = new RegExp(
  String.raw`^keychain://(${ENTRY_ID_SOURCE})(?:/(${FIELD_NAME_SOURCE}))?$`,
);
const ENVELOPE_VERSION = 1 as const;
const DEK_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const DEK_WRAP_AAD = new TextEncoder().encode("kmcode-keychain-dek-wrap:v1");

export const KEYCHAIN_PROVIDER_KIND = SecretProviderKind.make(KEYCHAIN_SECRET_PROVIDER_KIND);

export interface ParsedKeychainReference {
  readonly id: KeychainVaultEntryId;
  readonly field: string | undefined;
}

export const parseKeychainReference = (reference: string): ParsedKeychainReference | undefined => {
  if (reference.length > MAX_REFERENCE_LENGTH) return undefined;
  const match = KEYCHAIN_REFERENCE_PATTERN.exec(reference);
  if (!match || match[1] === undefined) return undefined;
  return {
    id: KeychainVaultEntryId.make(match[1]),
    field: match[2],
  };
};

export const formatKeychainReference = (id: string, field?: string): string =>
  field === undefined
    ? `${KEYCHAIN_REFERENCE_PREFIX}${id}`
    : `${KEYCHAIN_REFERENCE_PREFIX}${id}/${field}`;

export const definition = defineSecretProvider({
  kind: KEYCHAIN_PROVIDER_KIND,
  label: "Keychain Vault",
  configSchema: KeychainSecretProviderConfig,
  isReference: (reference) => parseKeychainReference(reference) !== undefined,
  referencePlaceholder: "keychain://entry-id/password",
  invalidReferenceMessage:
    "Use a Keychain Vault reference like keychain://entry-id or keychain://entry-id/field.",
});

export class LocalKeychainVaultError extends Schema.TaggedError<LocalKeychainVaultError>()(
  "LocalKeychainVaultError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export type KeychainProtectorBackend =
  | "os-keychain"
  | "safe-storage"
  | "kek-callback"
  | "local-keyfile";

export interface KeychainKeyProtector {
  readonly backend: KeychainProtectorBackend;
  readonly wrapKey: (dek: Uint8Array) => Effect.Effect<string, LocalKeychainVaultError>;
  readonly unwrapKey: (wrappedKey: string) => Effect.Effect<Uint8Array, LocalKeychainVaultError>;
}

/** Structural subset of ElectronSafeStorage so desktop main or tests can bridge OS keychain protection. */
export interface SafeStorageBridge<E = LocalKeychainVaultError> {
  readonly isEncryptionAvailable: Effect.Effect<boolean, E>;
  readonly encryptString: (value: string) => Effect.Effect<Uint8Array, E>;
  readonly decryptString: (value: Uint8Array) => Effect.Effect<string, E>;
}

/** Optional server-wide key protector (e.g. ElectronSafeStorage / OS Keychain bridge). */
export class KeychainVaultProtector extends Context.Service<
  KeychainVaultProtector,
  KeychainKeyProtector
>()("t3/secrets/LocalKeychainVault/KeychainVaultProtector") {}

const EncryptedPayload = Schema.fromJsonString(
  Schema.Struct({
    value: Schema.optionalKey(Schema.String),
    fields: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
);
const encodePayload = Schema.encodeEffect(EncryptedPayload);
const decodePayload = Schema.decodeUnknownOption(EncryptedPayload);

const StoredVaultEnvelope = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(ENVELOPE_VERSION),
    metadata: KeychainVaultEntryMetadata,
    envelope: Schema.Struct({
      alg: Schema.Literal("aes-256-gcm"),
      backend: Schema.Literals(["os-keychain", "safe-storage", "kek-callback", "local-keyfile"]),
      wrappedDek: Schema.String,
      iv: Schema.String,
      authTag: Schema.String,
      ciphertext: Schema.String,
    }),
  }),
);
type StoredVaultEnvelope = typeof StoredVaultEnvelope.Type;
const encodeEnvelope = Schema.encodeEffect(StoredVaultEnvelope);
const decodeEnvelope = Schema.decodeUnknownOption(StoredVaultEnvelope);

const decodeEntryId = Schema.decodeUnknownEffect(KeychainVaultEntryId);
const decodeMetadata = Schema.decodeUnknownEffect(KeychainVaultEntryMetadata);

const joinVaultPath = (base: string, ...segments: ReadonlyArray<string>): string => {
  const trimmedBase = base.replace(/[\\/]+$/, "");
  return [trimmedBase, ...segments].join("/");
};

const toBytes = (input: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(new ArrayBuffer(input.byteLength));
  copy.set(input);
  return copy;
};

const aesGcmEncrypt = (input: {
  readonly key: Uint8Array;
  readonly iv: Uint8Array;
  readonly plaintext: Uint8Array;
  readonly aad: Uint8Array;
}): Effect.Effect<
  { readonly ciphertext: Uint8Array; readonly authTag: Uint8Array },
  LocalKeychainVaultError
> =>
  Effect.tryPromise({
    try: async () => {
      if (input.key.byteLength !== DEK_BYTES) {
        throw new Error(`Expected ${DEK_BYTES}-byte AES-256-GCM key.`);
      }
      const cryptoKey = await crypto.subtle.importKey(
        "raw",
        toBytes(input.key),
        { name: "AES-GCM" },
        false,
        ["encrypt"],
      );
      const encrypted = new Uint8Array(
        await crypto.subtle.encrypt(
          {
            name: "AES-GCM",
            iv: toBytes(input.iv),
            additionalData: toBytes(input.aad),
            tagLength: AUTH_TAG_BYTES * 8,
          },
          cryptoKey,
          toBytes(input.plaintext),
        ),
      );
      const split = encrypted.byteLength - AUTH_TAG_BYTES;
      return {
        ciphertext: encrypted.subarray(0, split),
        authTag: encrypted.subarray(split),
      };
    },
    catch: (cause) =>
      new LocalKeychainVaultError({
        operation: "encrypt",
        message: "Failed to encrypt Keychain Vault payload.",
        cause,
      }),
  });

const aesGcmDecrypt = (input: {
  readonly key: Uint8Array;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly authTag: Uint8Array;
  readonly aad: Uint8Array;
}): Effect.Effect<Uint8Array, LocalKeychainVaultError> =>
  Effect.tryPromise({
    try: async () => {
      if (input.key.byteLength !== DEK_BYTES) {
        throw new Error(`Expected ${DEK_BYTES}-byte AES-256-GCM key.`);
      }
      if (input.authTag.byteLength !== AUTH_TAG_BYTES) {
        throw new Error("Invalid AES-256-GCM auth tag length.");
      }
      const cryptoKey = await crypto.subtle.importKey(
        "raw",
        toBytes(input.key),
        { name: "AES-GCM" },
        false,
        ["decrypt"],
      );
      const combined = new Uint8Array(
        new ArrayBuffer(input.ciphertext.byteLength + input.authTag.byteLength),
      );
      combined.set(input.ciphertext, 0);
      combined.set(input.authTag, input.ciphertext.byteLength);
      const decrypted = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: toBytes(input.iv),
          additionalData: toBytes(input.aad),
          tagLength: AUTH_TAG_BYTES * 8,
        },
        cryptoKey,
        combined,
      );
      return new Uint8Array(decrypted);
    },
    catch: (cause) =>
      new LocalKeychainVaultError({
        operation: "decrypt",
        message: "Failed to decrypt Keychain Vault payload.",
        cause,
      }),
  });

const entryAad = (id: string, kind: KeychainVaultEntryKind): Uint8Array =>
  new TextEncoder().encode(JSON.stringify({ v: ENVELOPE_VERSION, id, kind }));

/** Wraps per-entry DEKs via ElectronSafeStorage / OS Keychain string encryption. */
export const makeSafeStorageKeyProtector = <E>(
  bridge: SafeStorageBridge<E>,
  backend: KeychainProtectorBackend = "safe-storage",
): KeychainKeyProtector => ({
  backend,
  wrapKey: Effect.fn("LocalKeychainVault.safeStorageWrapKey")(function* (dek: Uint8Array) {
    const available = yield* bridge.isEncryptionAvailable.pipe(
      Effect.mapError(
        (cause) =>
          new LocalKeychainVaultError({
            operation: "wrapKey",
            message: "OS keychain encryption availability check failed.",
            cause,
          }),
      ),
    );
    if (!available) {
      return yield* new LocalKeychainVaultError({
        operation: "wrapKey",
        message: "OS keychain encryption is not available.",
      });
    }
    const wrapped = yield* bridge.encryptString(Buffer.from(dek).toString("base64")).pipe(
      Effect.mapError(
        (cause) =>
          new LocalKeychainVaultError({
            operation: "wrapKey",
            message: "OS keychain could not wrap vault key.",
            cause,
          }),
      ),
    );
    return Buffer.from(wrapped).toString("base64");
  }),
  unwrapKey: Effect.fn("LocalKeychainVault.safeStorageUnwrapKey")(function* (wrappedKey: string) {
    const available = yield* bridge.isEncryptionAvailable.pipe(
      Effect.mapError(
        (cause) =>
          new LocalKeychainVaultError({
            operation: "unwrapKey",
            message: "OS keychain encryption availability check failed.",
            cause,
          }),
      ),
    );
    if (!available) {
      return yield* new LocalKeychainVaultError({
        operation: "unwrapKey",
        message: "OS keychain encryption is not available.",
      });
    }
    const decoded = yield* bridge.decryptString(Buffer.from(wrappedKey, "base64")).pipe(
      Effect.mapError(
        (cause) =>
          new LocalKeychainVaultError({
            operation: "unwrapKey",
            message: "OS keychain could not unwrap vault key.",
            cause,
          }),
      ),
    );
    const dek = Uint8Array.from(Buffer.from(decoded, "base64"));
    if (dek.byteLength !== DEK_BYTES) {
      return yield* new LocalKeychainVaultError({
        operation: "unwrapKey",
        message: "Unwrapped vault key has invalid length.",
      });
    }
    return dek;
  }),
});

/** Wraps per-entry DEKs with a caller-supplied 32-byte KEK callback (OS keychain or test KEK). */
export const makeKekCallbackKeyProtector = <E = never>(
  getKek: () => Effect.Effect<Uint8Array, E> | Promise<Uint8Array> | Uint8Array,
  random: SecureRandom.SecureRandom["Service"],
  backend: KeychainProtectorBackend = "kek-callback",
): KeychainKeyProtector => {
  const resolveKek = (): Effect.Effect<Uint8Array, LocalKeychainVaultError> => {
    const raw = getKek();
    const effect: Effect.Effect<Uint8Array, LocalKeychainVaultError> = Effect.isEffect(raw)
      ? raw.pipe(
          Effect.mapError(
            (cause) =>
              new LocalKeychainVaultError({
                operation: "resolveKek",
                message: "Could not obtain Keychain Vault KEK.",
                cause,
              }),
          ),
        )
      : raw instanceof Uint8Array
        ? Effect.succeed(raw)
        : Effect.tryPromise({
            try: () => raw,
            catch: (cause) =>
              new LocalKeychainVaultError({
                operation: "resolveKek",
                message: "Could not obtain Keychain Vault KEK.",
                cause,
              }),
          });
    return effect.pipe(
      Effect.filterOrFail(
        (kek) => kek.byteLength === DEK_BYTES,
        () =>
          new LocalKeychainVaultError({
            operation: "resolveKek",
            message: `Keychain Vault KEK must be exactly ${DEK_BYTES} bytes.`,
          }),
      ),
    );
  };

  return {
    backend,
    wrapKey: Effect.fn("LocalKeychainVault.kekWrapKey")(function* (dek: Uint8Array) {
      const kek = yield* resolveKek();
      const iv = yield* random.randomBytes(IV_BYTES).pipe(
        Effect.mapError(
          (cause) =>
            new LocalKeychainVaultError({
              operation: "wrapKey",
              message: "Could not generate IV for vault key wrap.",
              cause,
            }),
        ),
      );
      const { ciphertext, authTag } = yield* aesGcmEncrypt({
        key: kek,
        iv,
        plaintext: dek,
        aad: DEK_WRAP_AAD,
      });
      return `v1:${Buffer.from(iv).toString("base64")}:${Buffer.from(authTag).toString("base64")}:${Buffer.from(ciphertext).toString("base64")}`;
    }),
    unwrapKey: Effect.fn("LocalKeychainVault.kekUnwrapKey")(function* (wrappedKey: string) {
      const parts = wrappedKey.split(":");
      if (parts.length !== 4 || parts[0] !== "v1") {
        return yield* new LocalKeychainVaultError({
          operation: "unwrapKey",
          message: "Malformed wrapped vault key envelope.",
        });
      }
      const kek = yield* resolveKek();
      const dek = yield* aesGcmDecrypt({
        key: kek,
        iv: Uint8Array.from(Buffer.from(parts[1]!, "base64")),
        authTag: Uint8Array.from(Buffer.from(parts[2]!, "base64")),
        ciphertext: Uint8Array.from(Buffer.from(parts[3]!, "base64")),
        aad: DEK_WRAP_AAD,
      });
      if (dek.byteLength !== DEK_BYTES) {
        return yield* new LocalKeychainVaultError({
          operation: "unwrapKey",
          message: "Unwrapped vault key has invalid length.",
        });
      }
      return dek;
    }),
  };
};

/** Headless/test fallback: stores a 32-byte KEK in an owner-only 0o600 file inside the vault directory. */
export const makeLocalKeyFileProtector = (
  vaultDir: string,
  fileSystem: FileSystem.FileSystem,
  random: SecureRandom.SecureRandom["Service"],
): KeychainKeyProtector => {
  const keyPath = joinVaultPath(vaultDir, ".vault-kek.bin");
  const loadOrCreateKek = Effect.gen(function* () {
    const existing = yield* fileSystem.readFile(keyPath).pipe(
      Effect.map((bytes) => Option.some(Uint8Array.from(bytes))),
      Effect.catchIf(
        (cause) => cause.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
    );
    if (Option.isSome(existing) && existing.value.byteLength === DEK_BYTES) {
      return existing.value;
    }
    yield* fileSystem.makeDirectory(vaultDir, { recursive: true, mode: 0o700 });
    yield* fileSystem.chmod(vaultDir, 0o700);
    const generated = yield* random.randomBytes(DEK_BYTES);
    const tempPath = `${keyPath}.${yield* random.uuidV4()}.tmp`;
    yield* Effect.gen(function* () {
      yield* fileSystem.writeFile(tempPath, generated, { flag: "wx", mode: 0o600 });
      yield* fileSystem.chmod(tempPath, 0o600);
      yield* fileSystem.link(tempPath, keyPath);
    }).pipe(
      Effect.ensuring(fileSystem.remove(tempPath, { force: true }).pipe(Effect.ignore)),
      Effect.catchIf(
        (cause) => cause.reason._tag === "AlreadyExists",
        () => Effect.void,
      ),
    );
    return Uint8Array.from(yield* fileSystem.readFile(keyPath));
  });
  return makeKekCallbackKeyProtector(() => loadOrCreateKek, random, "local-keyfile");
};

const writeFileAtomically = Effect.fn("LocalKeychainVault.writeFileAtomically")(function* (
  fileSystem: FileSystem.FileSystem,
  random: SecureRandom.SecureRandom["Service"],
  targetPath: string,
  content: Uint8Array,
) {
  const uuid = yield* random.uuidV4().pipe(
    Effect.mapError(
      (cause) =>
        new LocalKeychainVaultError({
          operation: "write",
          message: "Could not allocate temporary vault path.",
          cause,
        }),
    ),
  );
  const tempPath = `${targetPath}.${uuid}.tmp`;
  yield* Effect.gen(function* () {
    yield* fileSystem.writeFile(tempPath, content, { flag: "wx", mode: 0o600 });
    yield* fileSystem.chmod(tempPath, 0o600);
    yield* fileSystem.rename(tempPath, targetPath);
    yield* fileSystem.chmod(targetPath, 0o600);
  }).pipe(
    Effect.catch((cause) =>
      fileSystem.remove(tempPath, { force: true }).pipe(
        Effect.ignore,
        Effect.andThen(
          Effect.fail(
            new LocalKeychainVaultError({
              operation: "write",
              message: "Could not persist encrypted Keychain Vault entry.",
              cause,
            }),
          ),
        ),
      ),
    ),
  );
});

const readEntryEnvelope = (
  fileSystem: FileSystem.FileSystem,
  entryPath: string,
): Effect.Effect<Option.Option<StoredVaultEnvelope>, LocalKeychainVaultError> =>
  fileSystem.readFileString(entryPath).pipe(
    Effect.map((raw) => decodeEnvelope(raw)),
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.succeedNone
        : Effect.fail(
            new LocalKeychainVaultError({
              operation: "read",
              message: "Could not read Keychain Vault entry.",
              cause,
            }),
          ),
    ),
  );

const decryptEntryField = Effect.fn("LocalKeychainVault.decryptEntryField")(function* (
  envelope: StoredVaultEnvelope,
  protector: KeychainKeyProtector,
  field: string | undefined,
) {
  const dek = yield* protector.unwrapKey(envelope.envelope.wrappedDek);
  try {
    const plaintextBytes = yield* aesGcmDecrypt({
      key: dek,
      iv: Uint8Array.from(Buffer.from(envelope.envelope.iv, "base64")),
      ciphertext: Uint8Array.from(Buffer.from(envelope.envelope.ciphertext, "base64")),
      authTag: Uint8Array.from(Buffer.from(envelope.envelope.authTag, "base64")),
      aad: entryAad(envelope.metadata.id, envelope.metadata.kind),
    });
    const decoded = decodePayload(new TextDecoder().decode(plaintextBytes));
    plaintextBytes.fill(0);
    if (Option.isNone(decoded)) return Option.none<string>();
    const payload = decoded.value;
    const value =
      field === undefined
        ? (payload.value ??
          (payload.fields !== undefined && Object.hasOwn(payload.fields, "value")
            ? payload.fields["value"]
            : undefined))
        : payload.fields !== undefined && Object.hasOwn(payload.fields, field)
          ? payload.fields[field]
          : field === "value"
            ? payload.value
            : undefined;
    return value !== undefined && value.trim().length > 0 ? Option.some(value) : Option.none();
  } finally {
    dek.fill(0);
  }
});

export interface KeychainVaultPutInput {
  readonly id: string;
  readonly label: string;
  readonly kind: KeychainVaultEntryKind;
  readonly value?: string | undefined;
  readonly fields?: Readonly<Record<string, string>> | undefined;
  readonly originHint?: string | undefined;
  readonly last4?: string | undefined;
}

export interface LocalKeychainVaultService {
  readonly vaultDir: string;
  /** Encrypt and store a vault entry, returning metadata only (never raw secret values). */
  readonly put: (
    input: KeychainVaultPutInput,
  ) => Effect.Effect<KeychainVaultEntryMetadata, LocalKeychainVaultError>;
  /** List metadata-only descriptors of stored entries; never unwraps keys or returns raw values. */
  readonly list: Effect.Effect<ReadonlyArray<KeychainVaultEntryMetadata>, LocalKeychainVaultError>;
  readonly getMetadata: (
    id: string,
  ) => Effect.Effect<Option.Option<KeychainVaultEntryMetadata>, LocalKeychainVaultError>;
  /** Sealed read behind trusted server code / SecretResolver driver. */
  readonly readSecret: (
    reference: string,
  ) => Effect.Effect<Option.Option<string>, LocalKeychainVaultError>;
  readonly remove: (id: string) => Effect.Effect<void, LocalKeychainVaultError>;
}

export class LocalKeychainVault extends Context.Service<
  LocalKeychainVault,
  LocalKeychainVaultService
>()("t3/secrets/LocalKeychainVault") {}

/** Resolves override > context protector > Desktop safeStorage bridge env > local KEK keyfile. */
export const resolveDefaultProtector = Effect.fn("LocalKeychainVault.resolveDefaultProtector")(
  function* (vaultDir: string, overrideProtector?: KeychainKeyProtector) {
    if (overrideProtector !== undefined) {
      return overrideProtector;
    }
    const contextProtector = yield* Effect.serviceOption(KeychainVaultProtector);
    if (Option.isSome(contextProtector)) {
      return contextProtector.value;
    }
    const hostEnv = yield* HostProcess.Environment;
    const bridgeConfig = resolveDesktopCuaBridgeConfigFromEnv(hostEnv);
    if (bridgeConfig !== undefined) {
      const bridgeProtector = yield* Effect.try({
        try: () =>
          makeSafeStorageKeyProtector(
            createDesktopVaultSafeStorageBridge({
              url: bridgeConfig.url,
              token: bridgeConfig.token,
            }),
            "safe-storage",
          ),
        catch: (cause) =>
          new LocalKeychainVaultError({
            operation: "init",
            message: "Invalid Desktop CUA bridge configuration for Keychain Vault.",
            cause,
          }),
      }).pipe(
        Effect.catch(() =>
          Effect.logWarning(
            "Invalid Desktop CUA bridge configuration for Keychain Vault; falling back to local keyfile protector",
          ).pipe(Effect.as(undefined)),
        ),
      );
      if (bridgeProtector !== undefined) {
        return bridgeProtector;
      }
    }
    const fileSystem = yield* FileSystem.FileSystem;
    const random = yield* SecureRandom.SecureRandom;
    return makeLocalKeyFileProtector(vaultDir, fileSystem, random);
  },
);

export const makeLocalKeychainVault = Effect.fn("LocalKeychainVault.make")(function* (options: {
  readonly vaultDir: string;
  readonly protector?: KeychainKeyProtector;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const protector = yield* resolveDefaultProtector(options.vaultDir, options.protector);
  const entriesDir = joinVaultPath(options.vaultDir, "entries");
  const writeLock = yield* Semaphore.make(1);

  const ensureDirs = Effect.gen(function* () {
    yield* fileSystem.makeDirectory(entriesDir, { recursive: true, mode: 0o700 });
    yield* fileSystem.chmod(options.vaultDir, 0o700);
    yield* fileSystem.chmod(entriesDir, 0o700);
  }).pipe(
    Effect.mapError(
      (cause) =>
        new LocalKeychainVaultError({
          operation: "init",
          message: "Could not initialize Keychain Vault directory.",
          cause,
        }),
    ),
  );

  const entryPathFor = (rawId: string) =>
    decodeEntryId(rawId).pipe(
      Effect.mapError(
        (cause) =>
          new LocalKeychainVaultError({
            operation: "validate",
            message: "Invalid Keychain Vault entry id.",
            cause,
          }),
      ),
      Effect.map((id) => ({ id, filePath: joinVaultPath(entriesDir, `${id}.json`) })),
    );

  const put: LocalKeychainVaultService["put"] = Effect.fn("LocalKeychainVault.put")(
    function* (input) {
      const { id, filePath } = yield* entryPathFor(input.id);
      const cleanedFields: Record<string, string> = {};
      if (input.fields !== undefined) {
        for (const [key, val] of Object.entries(input.fields)) {
          if (!new RegExp(`^${FIELD_NAME_SOURCE}$`).test(key)) {
            return yield* new LocalKeychainVaultError({
              operation: "validate",
              message: `Invalid Keychain Vault field name "${key}".`,
            });
          }
          if (val.trim().length > 0) cleanedFields[key] = val;
        }
      }
      const fieldNames = Object.keys(cleanedFields).toSorted();
      const hasValue = input.value !== undefined && input.value.trim().length > 0;
      if (!hasValue && fieldNames.length === 0) {
        return yield* new LocalKeychainVaultError({
          operation: "validate",
          message: "Keychain Vault entry must include a non-empty value or at least one field.",
        });
      }
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          yield* ensureDirs;
          const now = yield* Clock.currentTimeMillis;
          const existing = yield* readEntryEnvelope(fileSystem, filePath);
          const createdAt = Option.isSome(existing) ? existing.value.metadata.createdAt : now;
          const metadata = yield* decodeMetadata({
            id,
            label: input.label,
            kind: input.kind,
            ...(input.originHint === undefined ? {} : { originHint: input.originHint }),
            ...(input.last4 === undefined ? {} : { last4: input.last4 }),
            ...(fieldNames.length === 0 ? {} : { fieldNames }),
            createdAt,
            updatedAt: now,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new LocalKeychainVaultError({
                  operation: "validate",
                  message: "Invalid Keychain Vault entry metadata.",
                  cause,
                }),
            ),
          );

          const payloadJson = yield* encodePayload({
            ...(hasValue ? { value: input.value! } : {}),
            ...(fieldNames.length === 0 ? {} : { fields: cleanedFields }),
          }).pipe(
            Effect.mapError(
              (cause) =>
                new LocalKeychainVaultError({
                  operation: "encode",
                  message: "Could not encode Keychain Vault payload.",
                  cause,
                }),
            ),
          );

          const dek = yield* random.randomBytes(DEK_BYTES).pipe(
            Effect.mapError(
              (cause) =>
                new LocalKeychainVaultError({
                  operation: "random",
                  message: "Could not generate vault entry key.",
                  cause,
                }),
            ),
          );
          const iv = yield* random.randomBytes(IV_BYTES).pipe(
            Effect.mapError(
              (cause) =>
                new LocalKeychainVaultError({
                  operation: "random",
                  message: "Could not generate vault entry IV.",
                  cause,
                }),
            ),
          );
          const plaintextBytes = new TextEncoder().encode(payloadJson);
          try {
            const { ciphertext, authTag } = yield* aesGcmEncrypt({
              key: dek,
              iv,
              plaintext: plaintextBytes,
              aad: entryAad(metadata.id, metadata.kind),
            });
            const wrappedDek = yield* protector.wrapKey(dek);
            const encodedEnvelope = yield* encodeEnvelope({
              version: ENVELOPE_VERSION,
              metadata,
              envelope: {
                alg: "aes-256-gcm",
                backend: protector.backend,
                wrappedDek,
                iv: Buffer.from(iv).toString("base64"),
                authTag: Buffer.from(authTag).toString("base64"),
                ciphertext: Buffer.from(ciphertext).toString("base64"),
              },
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new LocalKeychainVaultError({
                    operation: "encode",
                    message: "Could not encode Keychain Vault envelope.",
                    cause,
                  }),
              ),
            );
            yield* writeFileAtomically(
              fileSystem,
              random,
              filePath,
              new TextEncoder().encode(encodedEnvelope),
            );
            return metadata;
          } finally {
            dek.fill(0);
            plaintextBytes.fill(0);
          }
        }),
      );
    },
  );

  const list: LocalKeychainVaultService["list"] = Effect.gen(function* () {
    const files = yield* fileSystem.readDirectory(entriesDir).pipe(
      Effect.catch((cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed([] as ReadonlyArray<string>)
          : Effect.fail(
              new LocalKeychainVaultError({
                operation: "list",
                message: "Could not list Keychain Vault entries.",
                cause,
              }),
            ),
      ),
    );
    const items: Array<KeychainVaultEntryMetadata> = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const envelope = yield* readEntryEnvelope(fileSystem, joinVaultPath(entriesDir, file)).pipe(
        Effect.orElseSucceed(Option.none),
      );
      if (Option.isSome(envelope)) items.push(envelope.value.metadata);
    }
    return items.toSorted(
      (left, right) => left.label.localeCompare(right.label) || left.id.localeCompare(right.id),
    );
  }).pipe(Effect.withSpan("LocalKeychainVault.list"));

  const getMetadata: LocalKeychainVaultService["getMetadata"] = Effect.fn(
    "LocalKeychainVault.getMetadata",
  )(function* (rawId) {
    const { filePath } = yield* entryPathFor(rawId);
    const envelope = yield* readEntryEnvelope(fileSystem, filePath);
    return Option.map(envelope, (entry) => entry.metadata);
  });

  const readSecret: LocalKeychainVaultService["readSecret"] = Effect.fn(
    "LocalKeychainVault.readSecret",
  )(function* (reference) {
    const parsed = parseKeychainReference(reference);
    if (parsed === undefined) return Option.none();
    const filePath = joinVaultPath(entriesDir, `${parsed.id}.json`);
    const envelope = yield* readEntryEnvelope(fileSystem, filePath);
    if (Option.isNone(envelope)) return Option.none();
    return yield* decryptEntryField(envelope.value, protector, parsed.field);
  });

  const remove: LocalKeychainVaultService["remove"] = Effect.fn("LocalKeychainVault.remove")(
    function* (rawId) {
      const { filePath } = yield* entryPathFor(rawId);
      yield* writeLock.withPermits(1)(
        fileSystem.remove(filePath).pipe(
          Effect.catch((cause) =>
            cause.reason._tag === "NotFound"
              ? Effect.void
              : Effect.fail(
                  new LocalKeychainVaultError({
                    operation: "remove",
                    message: "Could not remove Keychain Vault entry.",
                    cause,
                  }),
                ),
          ),
        ),
      );
    },
  );

  return LocalKeychainVault.of({
    vaultDir: options.vaultDir,
    put,
    list,
    getMetadata,
    readSecret,
    remove,
  });
});

export const layer = Layer.effect(
  LocalKeychainVault,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* makeLocalKeychainVault({
      vaultDir: joinVaultPath(config.secretsDir, "keychain-vault", "default"),
    });
  }),
);

export const layerAt = (options: {
  readonly vaultDir: string;
  readonly protector?: KeychainKeyProtector;
}) => Layer.effect(LocalKeychainVault, makeLocalKeychainVault(options));

const readFromVaultDir = Effect.fn("LocalKeychainVault.readFromVaultDir")(function* (
  vaultDir: string,
  references: ReadonlyArray<string>,
  overrideProtector?: KeychainKeyProtector,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const protector = yield* resolveDefaultProtector(vaultDir, overrideProtector);
  const entriesDir = joinVaultPath(vaultDir, "entries");
  const values: Array<string | undefined> = [];
  for (const reference of references) {
    const parsed = parseKeychainReference(reference);
    if (parsed === undefined) {
      values.push(undefined);
      continue;
    }
    const resolved = yield* readEntryEnvelope(
      fileSystem,
      joinVaultPath(entriesDir, `${parsed.id}.json`),
    ).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeedNone,
          onSome: (envelope) => decryptEntryField(envelope, protector, parsed.field),
        }),
      ),
      Effect.catch((error) =>
        Effect.logWarning("Could not read secret from Keychain Vault", {
          operation: error.operation,
        }).pipe(Effect.as(Option.none<string>())),
      ),
    );
    values.push(Option.getOrUndefined(resolved));
  }
  return values;
});

/** Builds a SecretResolver-compatible driver for the local encrypted Keychain Vault. */
export const makeKeychainVaultDriver = (options?: {
  readonly defaultVaultDir?: string;
  readonly protector?: KeychainKeyProtector;
}) =>
  defineSecretProviderDriver({
    kind: definition.kind,
    definition,
    read: Effect.fn("LocalKeychainVaultDriver.read")(function* (config, references) {
      if (config.vaultDir !== undefined) {
        return yield* readFromVaultDir(config.vaultDir, references, options?.protector);
      }
      if (options?.defaultVaultDir !== undefined) {
        const vaultDir =
          config.vaultName === undefined
            ? options.defaultVaultDir
            : joinVaultPath(options.defaultVaultDir, config.vaultName);
        return yield* readFromVaultDir(vaultDir, references, options.protector);
      }
      const vaultService = yield* Effect.serviceOption(LocalKeychainVault);
      if (Option.isSome(vaultService) && config.vaultName === undefined) {
        const values: Array<string | undefined> = [];
        for (const reference of references) {
          const resolved = yield* vaultService.value.readSecret(reference).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not read secret from Keychain Vault", {
                operation: error.operation,
              }).pipe(Effect.as(Option.none<string>())),
            ),
          );
          values.push(Option.getOrUndefined(resolved));
        }
        return values;
      }
      const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
      if (Option.isNone(serverConfig)) {
        return references.map(() => undefined);
      }
      const vaultDir = joinVaultPath(
        serverConfig.value.secretsDir,
        "keychain-vault",
        config.vaultName ?? "default",
      );
      return yield* readFromVaultDir(vaultDir, references, options?.protector);
    }),
  });

export const driver = makeKeychainVaultDriver();
