import { assert, it } from "@effect/vitest";

import {
  parseProductProfile,
  resolveProductDisplayName,
  resolveProductIdentity,
  resolveProductUpdateRepository,
} from "./productIdentity.ts";

it("resolves KM Code's private Pi + OMP product identity without configuration", () => {
  const identity = resolveProductIdentity("pi-omp");

  assert.equal(identity.baseName, "KM Code");
  assert.equal(identity.packageName, "t3-pi-omp");
  assert.equal(identity.cliBinaryName, "t3-pi-omp");
  assert.equal(identity.bundleIdentifier, "com.t3tools.t3code.piomp");
  assert.equal(identity.productionScheme, "t3code-pi-omp");
  assert.equal(identity.stateDirectoryName, "t3code-pi-omp");
  assert.equal(resolveProductUpdateRepository("pi-omp"), "kmccleary3301/kmcode");
});

it("keeps the upstream identifiers while using KM Code branding", () => {
  const identity = resolveProductIdentity();

  assert.equal(identity.baseName, "KM Code");
  assert.equal(identity.packageName, "t3");
  assert.equal(identity.bundleIdentifier, "com.t3tools.t3code");
  assert.equal(identity.stateDirectoryName, "t3code");
  assert.equal(resolveProductDisplayName("pi-omp", "Local"), "KM Code");
});

it("parses the optional build profile conservatively", () => {
  assert.equal(parseProductProfile(undefined), "upstream");
  assert.equal(parseProductProfile("unknown"), "upstream");
  assert.equal(parseProductProfile(" pi-omp "), "pi-omp");
  assert.equal(
    resolveProductUpdateRepository("pi-omp", {
      T3CODE_DESKTOP_UPDATE_REPOSITORY: "owner/alternative",
    }),
    "owner/alternative",
  );
});
