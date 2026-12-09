import {
  ProviderDriverKind,
  suggestMcpServerName,
  type AgentMcpServer,
  type McpServerConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatAgentSourcesCompact,
  formatAgentSourcesDetail,
  groupConfiguredMcpServers,
  isAgentMcpServerImported,
  isMcpHttpUrl,
  sortAgentMcpServers,
  validMcpServerSettings,
} from "./mcpServerForm.logic";

describe("MCP server form logic", () => {
  it("accepts HTTP URLs that come from environment variables (#49646)", () => {
    expect(isMcpHttpUrl("https://mcp.example.com/mcp")).toBe(true);
    expect(isMcpHttpUrl("${MCP_URL:-https://tracker.example/mcp}")).toBe(true);
    expect(isMcpHttpUrl("${env:MCP_URL}")).toBe(true);
    expect(isMcpHttpUrl("https://mcp.${MCP_DOMAIN}:${MCP_PORT}/mcp")).toBe(true);
    expect(isMcpHttpUrl("https://mcp.1${MCP_DOMAIN}:8${MCP_PORT}/mcp")).toBe(true);
    expect(isMcpHttpUrl("tracker.example/mcp?token=${MCP_TOKEN}")).toBe(false);
    expect(isMcpHttpUrl("ftp://tracker.example/mcp")).toBe(false);
    expect(isMcpHttpUrl("")).toBe(false);

    expect(
      validMcpServerSettings({
        tracker: {
          enabled: true,
          transport: {
            type: "http",
            url: "${MCP_URL:-https://tracker.example/mcp}",
            headers: [],
          },
        },
      }),
    ).toBe(true);
  });

  it("keeps other projects' different variables and arguments importable (#49516, #49645)", () => {
    const source = {
      agent: "Claude",
      driver: ProviderDriverKind.make("claudeAgent"),
      file: "~/.claude.json",
    };
    const alphaArgs: AgentMcpServer = {
      name: "docs",
      transport: {
        type: "stdio",
        command: "docs-mcp",
        args: ["a b"],
        env: [{ name: "ENV", value: "${ALPHA}", sensitive: false }],
      },
      valuesToEnter: [],
      dropped: [],
      sources: [{ ...source, project: "~/work/alpha" }],
    };
    const betaArgs: AgentMcpServer = {
      ...alphaArgs,
      transport: {
        type: "stdio",
        command: "docs-mcp",
        args: ["a", "b"],
        env: [{ name: "ENV", value: "${ALPHA}", sensitive: false }],
      },
      sources: [{ ...source, project: "~/work/beta" }],
    };
    const gammaEnv: AgentMcpServer = {
      ...alphaArgs,
      transport: {
        type: "stdio",
        command: "docs-mcp",
        args: ["a b"],
        env: [{ name: "ENV", value: "${GAMMA}", sensitive: false }],
      },
      sources: [{ ...source, project: "~/work/gamma" }],
    };

    const saved: Readonly<Record<string, McpServerConfig>> = {
      docs: {
        enabled: true,
        transport: {
          type: "stdio",
          command: "docs-mcp",
          args: ["a b"],
          env: [{ name: "ENV", value: "${ALPHA}", sensitive: false }],
        },
      },
    };

    expect(isAgentMcpServerImported(alphaArgs, saved)).toBe(true);
    expect(isAgentMcpServerImported(betaArgs, saved)).toBe(false);
    expect(isAgentMcpServerImported(gammaEnv, saved)).toBe(false);
    expect(suggestMcpServerName("Docs MCP!", new Set(["docs-mcp"]))).toBe("docs-mcp-2");
    expect(suggestMcpServerName("t3-code", new Set())).toBe("t3-code-2");

    const sorted = sortAgentMcpServers([alphaArgs, betaArgs], saved);
    expect(sorted[0]).toBe(betaArgs);
    expect(sorted[1]).toBe(alphaArgs);
  });

  it("formats agent sources compactly and groups configured servers (#49729)", () => {
    const sources = [
      {
        agent: "Claude",
        driver: ProviderDriverKind.make("claudeAgent"),
        file: "~/.claude.json",
        project: "~/work/alpha",
      },
      {
        agent: "Codex",
        driver: ProviderDriverKind.make("codex"),
        file: "~/.codex/config.toml",
      },
    ];
    expect(formatAgentSourcesCompact(sources)).toBe("Claude · alpha, Codex");
    expect(formatAgentSourcesDetail(sources)).toBe(
      "Claude · ~/work/alpha (~/.claude.json)\nCodex (~/.codex/config.toml)",
    );

    const grouped = groupConfiguredMcpServers({
      zebra: {
        enabled: false,
        transport: { type: "stdio", command: "z", args: [], env: [] },
      },
      alpha: {
        enabled: true,
        transport: { type: "http", url: "https://a.example/mcp", headers: [] },
      },
    });
    expect(grouped.map((g) => [g.group, g.entries.map(([name]) => name)])).toEqual([
      ["enabled", ["alpha"]],
      ["disabled", ["zebra"]],
    ]);
  });
});
