import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

// Separate module avoids an import cycle between settings and provider instance contracts.
// Final once shipped: older builds drop entries whose key fails here, and erase them on their next save.
// Unlike provider slugs it may start with a digit, so a provider named "1Password" fits.
export const SecretProviderSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
);

export const SecretProviderId = SecretProviderSlug.pipe(Schema.brand("SecretProviderId"));
export type SecretProviderId = typeof SecretProviderId.Type;

// Provider-specific syntax is the secret provider driver's to check.
export const SecretReferencePath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(/^[^\r\n]+$/),
);

/** Points at a secret held by a configured secret provider; the secret itself is never stored. */
export const SecretReference = Schema.Struct({
  provider: SecretProviderId,
  reference: SecretReferencePath,
});
export type SecretReference = typeof SecretReference.Type;

export const KEYCHAIN_SECRET_PROVIDER_KIND = "keychain" as const;

export const KeychainVaultEntryId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
);
export type KeychainVaultEntryId = typeof KeychainVaultEntryId.Type;

export const KeychainVaultEntryKind = Schema.Literals(["login", "card", "otp", "secret"]);
export type KeychainVaultEntryKind = typeof KeychainVaultEntryKind.Type;

/** Metadata-only description of a Keychain Vault entry. Never includes raw secret values. */
export const KeychainVaultEntryMetadata = Schema.Struct({
  id: KeychainVaultEntryId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  kind: KeychainVaultEntryKind,
  originHint: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  last4: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(8))),
  fieldNames: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(64)))),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});
export type KeychainVaultEntryMetadata = typeof KeychainVaultEntryMetadata.Type;

export const KeychainSecretProviderConfig = Schema.Struct({
  vaultDir: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  vaultName: Schema.optionalKey(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(64),
      Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    ),
  ),
});
export type KeychainSecretProviderConfig = typeof KeychainSecretProviderConfig.Type;

export const STRIPE_LINK_SECRET_PROVIDER_KIND = "stripe_link" as const;

export const StripeLinkSpendRequestId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^lsrq_[A-Za-z0-9_-]{4,64}$/),
);
export type StripeLinkSpendRequestId = typeof StripeLinkSpendRequestId.Type;

export const StripeLinkSecretField = Schema.Literals([
  "card_number",
  "exp_month",
  "exp_year",
  "cvc",
  "link_pay_token",
  "shared_payment_token",
]);
export type StripeLinkSecretField = typeof StripeLinkSecretField.Type;

export const StripeLinkSecretProviderConfig = Schema.Struct({
  strictZeroBuffer: Schema.optionalKey(Schema.Boolean),
  clientId: Schema.optionalKey(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(128),
      Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]*$/),
    ),
  ),
  profileName: Schema.optionalKey(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(64),
      Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    ),
  ),
  testMode: Schema.optionalKey(Schema.Boolean),
});
export type StripeLinkSecretProviderConfig = typeof StripeLinkSecretProviderConfig.Type;
