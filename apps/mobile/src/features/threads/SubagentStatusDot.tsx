import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { MotionSwap, useMobileMotion } from "../../components/ui/Motion";
import { cn } from "../../lib/cn";
import type { MinimalAgentState, SubagentRowTone } from "./threadAgentsPresentation";

const TONE_CLASS = {
  completed: "bg-foreground-muted",
  failed: "bg-danger-foreground",
  stopped: "bg-foreground-muted",
} as const satisfies Record<Exclude<SubagentRowTone, "working">, string>;

export const SUBAGENT_TONE_TEXT_CLASS = {
  working: "text-primary-text",
  completed: "text-foreground-muted",
  failed: "text-danger-foreground",
  stopped: "text-foreground-muted",
} as const satisfies Record<SubagentRowTone, string>;

/** A dot, or the working loader. Both fill the same slot, so a row keeps its place when it ends. */
export function SubagentStatusDot({ tone }: { readonly tone: SubagentRowTone }) {
  return (
    <MotionSwap icon value={tone} className="size-3.5 shrink-0 items-center justify-center">
      {(shown) =>
        shown === "working" ? (
          <SymbolView name="agent.working" size={15} tintColorClassName="accent-primary-text" />
        ) : (
          <View className={cn("h-2 w-2 rounded-full", TONE_CLASS[shown])} />
        )
      }
    </MotionSwap>
  );
}

const GLYPH = {
  working: "agent.working",
  completed: "checkmark",
  pending: "clock",
  waiting: "pause",
  idle: "circle.dashed",
  stopped: "stop.fill",
  failed: "xmark",
  disconnected: "wifi.slash",
  input: "text.bubble",
  approval: "checkmark.shield",
} as const;

export function AgentGlyph({ state }: { readonly state: MinimalAgentState }) {
  const { reduced } = useMobileMotion();
  return (
    <MotionSwap
      icon
      value={state}
      className="size-[16px] shrink-0 items-center justify-center"
      aria-hidden
    >
      {(shown) => (
        <SymbolView
          name={reduced && shown === "working" ? "circle.dashed" : GLYPH[shown]}
          size={14}
          tintColorClassName={
            shown === "failed"
              ? "accent-danger-foreground"
              : shown === "approval" || shown === "input"
                ? "accent-warning-foreground"
                : "accent-icon-muted"
          }
        />
      )}
    </MotionSwap>
  );
}
