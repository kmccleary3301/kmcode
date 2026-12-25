import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { MotionSwap } from "../../components/ui/Motion";
import { cn } from "../../lib/cn";
import type { SubagentRowTone } from "./threadAgentsPresentation";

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
