import * as NodeAssert from "node:assert/strict";

import { CodexSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, it } from "vite-plus/test";

import {
  codexAppServerArgs,
  codexExecLaunchArgs,
  resolveCodexLaunchArgs,
} from "./codexLaunchArgs.ts";

const decodeCodexSettings = Schema.decodeUnknownSync(CodexSettings);

describe("resolveCodexLaunchArgs", () => {
  it("uses T3CODE_CODEX_LAUNCH_ARGS before configured settings", () => {
    NodeAssert.equal(
      resolveCodexLaunchArgs(" --strict-config ", { T3CODE_CODEX_LAUNCH_ARGS: "--enable foo" }),
      "--enable foo",
    );
  });

  it("uses configured settings when T3CODE_CODEX_LAUNCH_ARGS is empty", () => {
    NodeAssert.equal(
      resolveCodexLaunchArgs(" --strict-config ", { T3CODE_CODEX_LAUNCH_ARGS: "   " }),
      "--strict-config",
    );
  });

  it("ignores whitespace-only environment values", () => {
    NodeAssert.equal(resolveCodexLaunchArgs("", { T3CODE_CODEX_LAUNCH_ARGS: "   " }), "");
  });
});

describe("codexAppServerArgs", () => {
  it("returns the app-server command for empty launch args", () => {
    NodeAssert.deepStrictEqual(codexAppServerArgs(""), ["app-server"]);
  });

  it("appends parsed launch args after app-server", () => {
    NodeAssert.deepStrictEqual(codexAppServerArgs("--strict-config --enable foo"), [
      "app-server",
      "--strict-config",
      "--enable",
      "foo",
    ]);
  });

  it("preserves an escaped trailing space in saved launch arguments", () => {
    const settings = decodeCodexSettings({
      launchArgs: "--cloud-skills-snapshot /tmp/skills.json\\ ",
    });
    const launchArgs = resolveCodexLaunchArgs(settings.launchArgs, {});
    NodeAssert.deepStrictEqual(codexAppServerArgs(launchArgs), [
      "app-server",
      "--cloud-skills-snapshot",
      "/tmp/skills.json ",
    ]);
  });

  it("drops unescaped Unicode padding around saved launch arguments", () => {
    const settings = decodeCodexSettings({
      launchArgs: "\u00a0--strict-config\u00a0",
    });
    const launchArgs = resolveCodexLaunchArgs(settings.launchArgs, {});
    NodeAssert.deepStrictEqual(codexAppServerArgs(launchArgs), ["app-server", "--strict-config"]);
  });

  it("preserves an escaped trailing space in the environment override", () => {
    const settings = decodeCodexSettings({ launchArgs: "--strict-config" });
    const launchArgs = resolveCodexLaunchArgs(settings.launchArgs, {
      T3CODE_CODEX_LAUNCH_ARGS: "--cloud-skills-snapshot /tmp/skills.json\\ ",
    });
    NodeAssert.deepStrictEqual(codexAppServerArgs(launchArgs), [
      "app-server",
      "--cloud-skills-snapshot",
      "/tmp/skills.json ",
    ]);
  });
});

describe("codexExecLaunchArgs", () => {
  it("keeps shared codex flags and omits app-server-only flags", () => {
    NodeAssert.deepStrictEqual(
      codexExecLaunchArgs('--strict-config --enable foo --listen off --config model="gpt 5"'),
      ["--strict-config", "--enable", "foo", "--config", "model=gpt 5"],
    );
  });

  it("does not pair value-taking flags with adjacent flags", () => {
    NodeAssert.deepStrictEqual(codexExecLaunchArgs("--config --strict-config --enable --disable"), [
      "--strict-config",
    ]);
  });
});
