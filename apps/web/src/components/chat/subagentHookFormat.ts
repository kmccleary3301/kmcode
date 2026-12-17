import { toolVerb } from "@t3tools/client-runtime/work-log/presentation";
import type { OrchestrationV2SubagentLiveContent } from "@t3tools/contracts";
import { mFallback, msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

export function formatNativeDuration(milliseconds: number, m: MessageResolver = mFallback): string {
  if (milliseconds < 1_000) {
    const ms = Math.max(0, Math.round(milliseconds));
    return m(msg({ context: "elapsed time, milliseconds" })`${{ ms }}ms`);
  }
  const seconds = Math.floor(milliseconds / 1_000);
  if (seconds < 60) return m(msg({ context: "elapsed time, seconds" })`${{ seconds }}s`);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return m(msg({ context: "elapsed time, minutes" })`${{ minutes }}m`);
  const hours = minutes >= 600 ? Math.floor(minutes / 60) : Math.floor(minutes / 6) / 10;
  return m(msg({ context: "elapsed time, hours" })`${{ hours }}h`);
}

/** `└ Reading waiting.ts:50-140 · 4s`: what a live agent is doing right now. */
export function formatLiveHookLine(
  currentTool: {
    readonly name: string;
    readonly intent?: string | undefined;
    readonly argsPreview?: string | undefined;
    readonly elapsedMs?: number | undefined;
  },
  m: MessageResolver = mFallback,
): string {
  const intent = currentTool.intent?.trim();
  const object = currentTool.argsPreview?.trim();
  const body =
    intent && intent !== currentTool.name
      ? intent
      : `${toolVerb(currentTool.name, true, m)}${object ? ` ${object}` : ""}`;
  return currentTool.elapsedMs !== undefined && currentTool.elapsedMs >= 1_000
    ? `└ ${body} · ${formatNativeDuration(currentTool.elapsedMs, m)}`
    : `└ ${body}`;
}

/** Pi sends both `name {arguments}` previews and raw tool output in the same text field. */
export function formatSubagentLiveText(
  live: OrchestrationV2SubagentLiveContent,
  m: MessageResolver = mFallback,
): string {
  if (live.kind !== "tool" || live.truncated) return live.text;
  const match = /^([\w.-]+) (\{.*\})$/u.exec(live.text);
  return match?.[1] ? formatLiveHookLine({ name: match[1], argsPreview: match[2] }, m) : live.text;
}
