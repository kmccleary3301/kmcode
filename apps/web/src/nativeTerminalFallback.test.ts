import { describe, expect, it } from "vite-plus/test";

import {
  nativeTerminalFallbackFromItem,
  nativeTerminalLaunchPlan,
  type NativeTerminalFallback,
} from "./nativeTerminalFallback";

describe("native terminal fallback", () => {
  it("accepts only supported provider fallbacks", () => {
    const fallback: NativeTerminalFallback = {
      runtime: "pi",
      providerInstanceId: "pi/worktree 7",
      feature: "interactive-ui",
    };

    expect(nativeTerminalFallbackFromItem({ nativeTerminalFallback: fallback })).toEqual(fallback);
    expect(
      nativeTerminalFallbackFromItem({
        nativeTerminalFallback: {
          runtime: "codex",
          providerInstanceId: "worker",
          feature: "interactive-ui",
        },
      }),
    ).toBeUndefined();
    expect(nativeTerminalFallbackFromItem({ nativeTerminalFallback: null })).toBeUndefined();
    expect(nativeTerminalFallbackFromItem(null)).toBeUndefined();
  });

  it("builds a safe stable terminal id and preserves the provider command", () => {
    expect(
      nativeTerminalLaunchPlan({
        runtime: "omp",
        providerInstanceId: "provider / worker 7",
        feature: "terminal-ui",
      }),
    ).toEqual({ terminalId: "native-omp-provider-worker-7", command: "omp" });
    expect(
      nativeTerminalLaunchPlan({ runtime: "pi", providerInstanceId: "!!!", feature: "search" }),
    ).toEqual({ terminalId: "native-pi-provider", command: "pi" });
  });
});
