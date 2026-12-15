export interface NativeTerminalFallback {
  readonly runtime: "pi" | "omp";
  readonly providerInstanceId: string;
  readonly feature: string;
}

export interface NativeTerminalLaunchPlan {
  readonly terminalId: string;
  readonly command: NativeTerminalFallback["runtime"];
}

export function nativeTerminalFallbackFromItem(item: unknown): NativeTerminalFallback | undefined {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined;
  if (!("nativeTerminalFallback" in item)) return undefined;
  const fallback = item.nativeTerminalFallback;
  return isNativeTerminalFallback(fallback) ? fallback : undefined;
}

function isNativeTerminalFallback(value: unknown): value is NativeTerminalFallback {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "runtime" in value &&
    (value.runtime === "pi" || value.runtime === "omp") &&
    "providerInstanceId" in value &&
    typeof value.providerInstanceId === "string" &&
    "feature" in value &&
    typeof value.feature === "string"
  );
}

export function nativeTerminalLaunchPlan(
  fallback: NativeTerminalFallback,
): NativeTerminalLaunchPlan {
  const instanceSegment = fallback.providerInstanceId
    .replaceAll(/[^A-Za-z0-9_-]/gu, "-")
    .replaceAll(/-+/gu, "-")
    .replaceAll(/^-|-$/gu, "")
    .slice(0, 80);
  return {
    terminalId: `native-${fallback.runtime}-${instanceSegment || "provider"}`,
    command: fallback.runtime,
  };
}
