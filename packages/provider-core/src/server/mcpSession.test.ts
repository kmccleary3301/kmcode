import { describe, expect, it } from "vite-plus/test";
import {
  CODEX_DIRECT_ONLY_T3_TOOLS,
  CODEX_DIRECT_ONLY_T3_TOOL_SET,
  withAgentDeviceEnvironment,
} from "./mcpSession.ts";

describe("codex direct-only T3 tools", () => {
  it("routes wait/delegate and CUA tools directly outside Code Mode", () => {
    expect(CODEX_DIRECT_ONLY_T3_TOOLS).toEqual([
      "t3_thread_wait",
      "delegate_task",
      "cua_status",
      "cua_batch",
      "cua_desktop",
      "cua_chrome",
      "cua_docs",
    ]);
    for (const name of CODEX_DIRECT_ONLY_T3_TOOLS) {
      expect(CODEX_DIRECT_ONLY_T3_TOOL_SET.has(name)).toBe(true);
    }
  });
});

describe("device CLI environment", () => {
  it("preserves provider credentials and commands while routing devices to the owned daemon", () => {
    const environment = withAgentDeviceEnvironment(
      { PATH: "/provider/bin:/usr/bin", PROVIDER_KEY: "fixture" },
      {
        agentDeviceEnvironment: {
          PATH: "/t3/device/bin",
          PATH_SEPARATOR: ":",
          AGENT_DEVICE_DAEMON_BASE_URL: "http://127.0.0.1:9000",
          AGENT_DEVICE_DAEMON_AUTH_TOKEN: "fixture-device",
        },
      },
    );
    expect(environment).toEqual({
      PATH: "/t3/device/bin:/provider/bin:/usr/bin",
      PROVIDER_KEY: "fixture",
      AGENT_DEVICE_DAEMON_BASE_URL: "http://127.0.0.1:9000",
      AGENT_DEVICE_DAEMON_AUTH_TOKEN: "fixture-device",
    });
  });
});
