import { describe, expect, it } from "@effect/vitest";

import packageJson from "../package.json" with { type: "json" };
import { formatCliVersion, resolveCliVersionBinaryName } from "./cliVersion.ts";

describe("cliVersion", () => {
  it("formats plain output when stdout is not a TTY", () => {
    expect(
      formatCliVersion({
        env: {},
        argv: ["node", "/usr/local/bin/t3"],
        isTTY: false,
      }),
    ).toBe(`t3 v${packageJson.version}\n`);
  });

  it("formats ANSI output when stdout is a TTY and NO_COLOR is unset", () => {
    expect(
      formatCliVersion({
        env: { TERM: "xterm-256color" },
        argv: ["node", "/usr/local/bin/t3"],
        isTTY: true,
        version: "1.2.3",
      }),
    ).toBe("\x1b[1mt3\x1b[0m \x1b[2mv\x1b[0m\x1b[1m1.2.3\x1b[0m\n");
  });

  it("respects NO_COLOR and TERM=dumb", () => {
    expect(
      formatCliVersion({
        env: { NO_COLOR: "1", FORCE_COLOR: "1" },
        argv: ["node", "/usr/local/bin/t3"],
        isTTY: true,
        version: "1.2.3",
      }),
    ).toBe("t3 v1.2.3\n");
    expect(
      formatCliVersion({
        env: { TERM: "dumb", FORCE_COLOR: "1" },
        argv: ["node", "/usr/local/bin/t3"],
        isTTY: true,
        version: "1.2.3",
      }),
    ).toBe("t3 v1.2.3\n");
  });

  it("preserves the pi-omp CLI binary name across env and entrypoint heuristics", () => {
    expect(resolveCliVersionBinaryName({ T3_PRODUCT_PROFILE: "pi-omp" }, ["node", "t3"])).toBe(
      "t3-pi-omp",
    );
    expect(
      resolveCliVersionBinaryName({ T3_PRODUCT_PACKAGE_NAME: "t3-pi-omp" }, ["node", "t3"]),
    ).toBe("t3-pi-omp");
    expect(resolveCliVersionBinaryName({}, ["node", "/usr/local/bin/t3-pi-omp"])).toBe("t3-pi-omp");
    expect(
      resolveCliVersionBinaryName({}, ["node", "/opt/app/node_modules/t3-pi-omp/dist/bin.mjs"]),
    ).toBe("t3-pi-omp");
    expect(resolveCliVersionBinaryName({ T3_PRODUCT_PROFILE: "upstream" }, ["node", "t3-pi-omp"])).toBe(
      "t3",
    );
  });
});
