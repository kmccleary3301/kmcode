import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { SHORT_FADE_IN } from "../../../components/ui/Motion";
import { cn } from "../../../lib/cn";
import { MOBILE_MOTION } from "../../../lib/designTokens";
import { MOBILE_TRANSITION } from "../../../lib/easing";
import { NativeWorkspaceTabActivityContext } from "../../../native/v5-workspace-context";

/**
 * A tab mounts on first visit, then stays a live native view under the shown one, like iOS's
 * retained tabs. `display: none` (what `<Activity>` does) makes Fabric rebuild a pane's views on
 * every switch. Code that must act for the shown tab only reads `NativeWorkspaceTabActivityContext`.
 */
export function WorkspaceTabPanes<Tab extends string>(props: {
  readonly tabs: readonly Tab[];
  readonly selected: Tab;
  readonly renderTab: (tab: Tab) => ReactNode;
  /** The page color. A pane covers the one under it, so it must be opaque. */
  readonly className?: string;
}) {
  const [visited, setVisited] = useState<readonly Tab[]>(() => [props.selected]);
  const [shown, setShown] = useState({ tab: props.selected, previous: props.selected });
  if (shown.tab !== props.selected) setShown({ tab: props.selected, previous: shown.tab });
  if (!visited.includes(props.selected)) {
    setVisited([...visited, props.selected]);
  }
  return (
    <LayoutAnimationConfig skipEntering>
      <View className="flex-1">
        {props.tabs.map((tab) =>
          visited.includes(tab) ? (
            <WorkspaceTabPane
              key={tab}
              tab={tab}
              active={tab === props.selected}
              covers={
                props.tabs.indexOf(tab) >
                props.tabs.indexOf(tab === shown.tab ? shown.previous : shown.tab)
              }
              className={props.className}
              renderTab={props.renderTab}
            />
          ) : null,
        )}
      </View>
    </LayoutAnimationConfig>
  );
}

/**
 * Only the upper of the two panes fades, over the lower one at full strength. Fading both would
 * dim what they share, and the New thread button blinked on every switch.
 */
function paneFade(active: boolean, covers: boolean) {
  return {
    opacity: active ? 1 : 0,
    transitionProperty: "opacity",
    transitionDuration: covers ? MOBILE_MOTION.adjust : 0,
    transitionDelay: active || covers ? 0 : MOBILE_MOTION.adjust,
    transitionTimingFunction: MOBILE_TRANSITION.arrive,
  } as const;
}

// A component of its own so the compiler keeps each pane's element while its inputs hold: a
// selection change then re-renders only what reads the selection, not every mounted tab.
function WorkspaceTabPane<Tab extends string>(props: {
  readonly tab: Tab;
  readonly active: boolean;
  readonly covers: boolean;
  readonly className?: string;
  readonly renderTab: (tab: Tab) => ReactNode;
}) {
  // Whether this pane is the shown one, read by cleanups after the switch has committed.
  const activeRef = useRef(props.active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed active flag to a ref that cleanups read after the tab switch commits
  useLayoutEffect(() => {
    activeRef.current = props.active;
  }, [props.active]);
  const activity = { active: props.active, isActive: () => activeRef.current };
  return (
    <NativeWorkspaceTabActivityContext value={activity}>
      <Animated.View
        entering={props.covers ? SHORT_FADE_IN : undefined}
        className={cn("bg-screen", props.className)}
        style={[StyleSheet.absoluteFill, paneFade(props.active, props.covers)]}
        // Android otherwise fades every child by itself, and the lower pane shows through them all.
        needsOffscreenAlphaCompositing
        pointerEvents={props.active ? "auto" : "none"}
        importantForAccessibility={props.active ? "auto" : "no-hide-descendants"}
        accessibilityElementsHidden={!props.active}
      >
        {props.renderTab(props.tab)}
      </Animated.View>
    </NativeWorkspaceTabActivityContext>
  );
}
