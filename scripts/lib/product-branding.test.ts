import { assert, describe, it } from "@effect/vitest";

import { productBrandingTransform } from "./product-branding.ts";

const DESKTOP_ID = "/repo/apps/desktop/src/app/DesktopApp.ts";

describe("productBrandingTransform", () => {
  it("renames UI text but keeps desktop message sources and on-disk names", () => {
    const transform = productBrandingTransform({ profile: "pi-omp", keepMessageSources: true });
    const source = [
      `dialog("Allow Screen Recording, then restart T3 Code.");`,
      `m(msg("T3 Code failed to start"));`,
      "m(msg(\n  `Downloading ${{ version }}. T3 Code restarts when it is done.`,\n));",
      "m(msg`Version ${{ version }}. T3 Code tries again.`);",
      `const legacy = ["T3 Code (Alpha)", "T3 Code (Dev)"];`,
      `const marker = "Written by T3 Code: runs the CLI.";`,
      `label("T3 Code Desktop");`,
    ].join("\n");
    assert.equal(
      transform(source, DESKTOP_ID)?.code,
      [
        `dialog("Allow Screen Recording, then restart KM Code.");`,
        `m(msg("T3 Code failed to start"));`,
        "m(msg(\n  `Downloading ${{ version }}. T3 Code restarts when it is done.`,\n));",
        "m(msg`Version ${{ version }}. T3 Code tries again.`);",
        `const legacy = ["T3 Code (Alpha)", "T3 Code (Dev)"];`,
        `const marker = "Written by T3 Code: runs the CLI.";`,
        `label("KM Code Desktop");`,
      ].join("\n"),
    );
  });

  it("renames hashed web messages and leaves upstream builds and dependencies alone", () => {
    const source = `jsx(T, { _hash: "de5c52c3f47ff209", children: "Sent by T3 Code" })`;
    const web = productBrandingTransform({ profile: "pi-omp", keepMessageSources: false });
    assert.equal(
      web(source, "/repo/apps/web/src/components/chat/Row.tsx")?.code,
      `jsx(T, { _hash: "de5c52c3f47ff209", children: "Sent by KM Code" })`,
    );
    assert.isNull(web(source, "/repo/node_modules/some-dep/apps/web/src/index.js"));
    const upstream = productBrandingTransform({ profile: "upstream", keepMessageSources: false });
    assert.isNull(upstream(source, "/repo/apps/web/src/components/chat/Row.tsx"));
  });
});
