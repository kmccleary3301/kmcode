import { makeSecretProviderDefinitionRegistry } from "@t3tools/secret-provider-core/shared/definition";
import { builtInSecretProviderDefinitions } from "@t3tools/secret-provider-definitions/registry";
import * as OnePasswordDriver from "@t3tools/secret-provider-onepassword/server/driver";

import * as LocalKeychainVault from "./LocalKeychainVault.ts";
import * as StripeLinkSecretProvider from "./StripeLinkSecretProvider.ts";

/** In the shared registry's order. */
export const BUILT_IN_SECRET_PROVIDER_DRIVER_LIST = [
  OnePasswordDriver.driver,
  LocalKeychainVault.driver,
  StripeLinkSecretProvider.driver,
] as const;

export const secretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  ...builtInSecretProviderDefinitions.definitions,
  LocalKeychainVault.definition,
  StripeLinkSecretProvider.definition,
]);
