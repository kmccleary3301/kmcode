import { assert, describe, it } from "@effect/vitest";
import { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";

import { GrokProviderCapabilities, grokLaunchRuntimeMode } from "./GrokAdapter.ts";

const runtimePolicy = (
  runtimeMode: "approval-required" | "auto" | "full-access",
  override: Partial<ProviderAdapterRuntimePolicy> = {},
) =>
  ProviderAdapterRuntimePolicy.make({
    runtimeMode,
    interactionMode: "default",
    cwd: "/workspace",
    ...override,
  });

describe("Grok ACP adapter", () => {
  it("advertises the Grok session, thread, tool, and subagent capabilities", () => {
    assert.isTrue(GrokProviderCapabilities.sessions.supportsModelSwitchInSession);
    assert.isTrue(GrokProviderCapabilities.threads.canReadThreadSnapshot);
    assert.isFalse(GrokProviderCapabilities.threads.canForkThread);
    assert.isTrue(GrokProviderCapabilities.tools.supportsMcpTools);
    assert.isTrue(GrokProviderCapabilities.subagents.supportsSubagents);
    assert.isTrue(GrokProviderCapabilities.subagents.exposesSubagentThreadIds);
  });

  it("uses the requested runtime mode unless explicit policy requires asking", () => {
    assert.equal(grokLaunchRuntimeMode(runtimePolicy("auto")), "auto");
    assert.equal(
      grokLaunchRuntimeMode(runtimePolicy("full-access", { approvalPolicy: "on-request" })),
      "approval-required",
    );
    assert.equal(
      grokLaunchRuntimeMode(
        runtimePolicy("full-access", { sandboxPolicy: { type: "workspaceWrite" } }),
      ),
      "approval-required",
    );
  });
});
