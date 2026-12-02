import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@t3tools/contracts";
import {
  applyThreadToolOverrides,
  resolveThreadAgentTools,
  withThreadToolOverride,
} from "./agentTools.ts";

describe("agent tools", () => {
  it("merges project settings and applies per-thread server and skill switches", () => {
    const projectId = ProjectId.make("project-mcp-tools");
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        docs: {
          enabled: true,
          transport: { type: "http" as const, url: "https://docs.example/mcp", headers: [] },
        },
      },
      disabledSkills: ["Lint"],
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            docs: { enabled: false },
            search: {
              enabled: true,
              transport: {
                type: "stdio" as const,
                command: "search-mcp",
                args: [],
                env: [],
              },
            },
          },
          disabledSkills: { Formatter: true },
        },
      },
    };

    const project = resolveThreadAgentTools(settings, projectId);
    expect(project.mcpServers.docs?.enabled).toBe(false);
    expect(project.mcpServers.search?.enabled).toBe(true);
    expect(project.disabledSkills).toEqual(["Lint", "Formatter"]);

    const thread = applyThreadToolOverrides(project, {
      mcpServers: { docs: true },
      skills: { Formatter: true, lint: true },
    });
    expect(thread.mcpServers.docs?.enabled).toBe(true);
    expect(thread.disabledSkills).toEqual([]);
  });

  it("drops a thread switch when it matches the setting default", () => {
    const next = withThreadToolOverride(
      { mcpServers: { docs: false } },
      "mcpServers",
      "docs",
      true,
      true,
    );
    expect(next).toEqual({});
  });
});
