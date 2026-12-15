// oxlint-disable-next-line effecttsgo/node-builtin-import -- Temporary config, SQLite, and filesystem fixtures use native Node APIs outside Effect programs.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Temporary config, SQLite, and filesystem fixtures use native Node APIs outside Effect programs.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { ProviderModelRoleError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  parseModelRoleSelector,
  readModelRoles,
  readRecentModels,
  writeModelRole,
} from "./NativeModelRoles.ts";

const isProviderModelRoleError = Schema.is(ProviderModelRoleError);

async function withAgentDir<T>(run: (agentDir: string) => Promise<T>): Promise<T> {
  const agentDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "omp-roles-"));
  try {
    return await run(agentDir);
  } finally {
    await NodeFSP.rm(agentDir, { recursive: true, force: true });
  }
}

describe("parseModelRoleSelector", () => {
  it("understands thinking levels, aliases, fallbacks, and provider model tags", () => {
    expect(parseModelRoleSelector("openai-codex/gpt-5.4:high")).toEqual({
      model: "openai-codex/gpt-5.4",
      thinkingLevel: "high",
      aliasOf: null,
    });
    expect(parseModelRoleSelector("ollama/llama3:8b")).toEqual({
      model: "ollama/llama3:8b",
      thinkingLevel: null,
      aliasOf: null,
    });
    expect(parseModelRoleSelector("@slow:high")).toEqual({
      model: null,
      thinkingLevel: "high",
      aliasOf: "slow",
    });
    expect(parseModelRoleSelector("*")).toEqual({
      model: null,
      thinkingLevel: null,
      aliasOf: "default",
    });
    expect(parseModelRoleSelector("a/one:low, b/two")).toEqual({
      model: "a/one",
      thinkingLevel: "low",
      aliasOf: null,
    });
  });
});

describe("OMP model role config", () => {
  it("updates one binding while preserving comments, order, and unrelated settings", async () => {
    await withAgentDir(async (agentDir) => {
      const configPath = NodePath.join(agentDir, "config.yml");
      await NodeFSP.writeFile(
        configPath,
        [
          "# harness config",
          "theme: dark",
          "modelRoles:",
          "  smol: a/fast # cheap",
          "  reviewer: b/careful:max",
          "  default: c/main",
          "",
        ].join("\n"),
        { mode: 0o600 },
      );

      const { roles } = await writeModelRole(agentDir, "smol", "d/faster", "high");
      const text = await NodeFSP.readFile(configPath, "utf8");
      expect(text).toContain("# harness config");
      expect(text).toContain("theme: dark");
      expect(text).toContain("smol: d/faster:high # cheap");
      expect(text.indexOf("smol:")).toBeLessThan(text.indexOf("reviewer:"));
      expect((await NodeFSP.stat(configPath)).mode & 0o777).toBe(0o600);
      expect(roles.find((role) => role.role === "smol")).toMatchObject({
        selector: "d/faster:high",
        model: "d/faster",
        thinkingLevel: "high",
      });
      expect(roles.find((role) => role.role === "reviewer")).toMatchObject({
        model: "b/careful",
        thinkingLevel: "max",
      });
      expect(roles.find((role) => role.role === "plan")?.selector).toBeNull();
    });
  });

  it("rebinds only the primary model in a fallback chain and serializes concurrent writes", async () => {
    await withAgentDir(async (agentDir) => {
      const configPath = NodePath.join(agentDir, "config.yml");
      await NodeFSP.writeFile(configPath, "modelRoles:\n  slow: a/deep:high, b/backup,c/last\n");
      const { roles } = await writeModelRole(agentDir, "slow", "x/new", "max");
      expect(roles.find((role) => role.role === "slow")?.selector).toBe(
        "x/new:max, b/backup, c/last",
      );

      await Promise.all(
        ["default", "smol", "plan", "task"].map((role, index) =>
          writeModelRole(agentDir, role, `p/m${index}`),
        ),
      );
      const concurrentRoles = (await readModelRoles(agentDir)).roles;
      expect(concurrentRoles.slice(0, 5).map((role) => role.model)).toEqual([
        "p/m0",
        "p/m1",
        "x/new",
        "p/m2",
        "p/m3",
      ]);
    });
  });

  it("rejects malformed selectors without modifying the config", async () => {
    await withAgentDir(async (agentDir) => {
      const configPath = NodePath.join(agentDir, "config.yml");
      const original = "modelRoles:\n  task: a/b\n";
      await NodeFSP.writeFile(configPath, original);
      const failures = await Promise.all([
        writeModelRole(agentDir, "task", "no-slash").catch((cause: unknown) => cause),
        writeModelRole(agentDir, "task", "a/b, c/d").catch((cause: unknown) => cause),
        writeModelRole(agentDir, "task", "a/b", "turbo").catch((cause: unknown) => cause),
      ]);
      expect(failures.every(isProviderModelRoleError)).toBe(true);
      expect(await NodeFSP.readFile(configPath, "utf8")).toBe(original);
      await NodeFSP.writeFile(configPath, "modelRoles: a/b\n");
      const malformed = await writeModelRole(agentDir, "task", "c/d").catch(
        (cause: unknown) => cause,
      );
      if (!isProviderModelRoleError(malformed)) {
        throw new Error("Expected an invalid model role error");
      }
      expect(malformed.code).toBe("invalid");
    });
  });
});

describe("readRecentModels", () => {
  it("reads most recent usage first and treats a missing database as empty", async () => {
    await withAgentDir(async (agentDir) => {
      expect(await readRecentModels(agentDir)).toEqual([]);
      const db = new NodeSqlite.DatabaseSync(NodePath.join(agentDir, "agent.db"));
      try {
        db.exec(
          "CREATE TABLE model_usage (model_key TEXT PRIMARY KEY, last_used_at INTEGER NOT NULL)",
        );
        db.exec("INSERT INTO model_usage VALUES ('a/old', 100), ('b/new', 200)");
      } finally {
        db.close();
      }
      expect(await readRecentModels(agentDir)).toEqual([
        { model: "b/new", usedAt: "1970-01-01T00:03:20.000Z" },
        { model: "a/old", usedAt: "1970-01-01T00:01:40.000Z" },
      ]);
    });
  });
});
