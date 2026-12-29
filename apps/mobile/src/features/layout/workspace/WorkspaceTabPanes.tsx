import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { View } from "react-native";

import { FadePane } from "../../../components/ui/Motion";
import { cn } from "../../../lib/cn";
import { NativeWorkspaceTabActivityContext } from "../../../native/v5-workspace-context";

/**
 * After its first mount a tab stays a live native view under the shown one, like iOS's
 * retained tabs. `display: none` (what `<Activity>` does) makes Fabric rebuild a pane's views on
 * every switch. Code that must act for the shown tab only reads `NativeWorkspaceTabActivityContext`.
 */
export function WorkspaceTabPanes<Tab extends string>(props: {
  readonly tabs: readonly Tab[];
  readonly selected: Tab;
  readonly prewarm?: Tab | undefined;
  /** A page beside the tabs lies over them, so the shown one makes way as for another tab. */
  readonly covered?: boolean;
  readonly renderTab: (tab: Tab) => ReactNode;
  /** The page color, also of the ground the panes fade on. */
  readonly className?: string;
}) {
  const [first] = useState(props.selected);
  const [visited, setVisited] = useState<readonly Tab[]>([first]);
  const prewarm = props.prewarm;
  const warm = prewarm === undefined || visited.includes(prewarm);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- let the first list draw before warming the virtualized rows of a second tab
  useEffect(() => {
    if (prewarm === undefined || warm) return;
    const handle = requestIdleCallback(() => {
      startTransition(() => {
        setVisited((tabs) => (tabs.includes(prewarm) ? tabs : [...tabs, prewarm]));
      });
    });
    return () => cancelIdleCallback(handle);
  }, [prewarm, warm]);
  if (!visited.includes(props.selected)) {
    setVisited([...visited, props.selected]);
  }
  return (
    // Its own view, or the pane in front would also cover the bar next to it.
    <View className={cn("flex-1 bg-screen", props.className)} collapsable={false}>
      {props.tabs.map((tab) =>
        visited.includes(tab) ? (
          <WorkspaceTabPane
            key={tab}
            tab={tab}
            active={tab === props.selected}
            covered={props.covered === true}
            initial={tab === first}
            className={props.className}
            renderTab={props.renderTab}
          />
        ) : null,
      )}
    </View>
  );
}

// A component of its own so the compiler keeps each pane's element while its inputs hold: a
// selection change then re-renders only what reads the selection, not every mounted tab.
function WorkspaceTabPane<Tab extends string>(props: {
  readonly tab: Tab;
  readonly active: boolean;
  readonly covered: boolean;
  readonly initial: boolean;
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
      <FadePane
        active={props.active && !props.covered}
        initial={props.initial}
        className={cn("bg-screen", props.className)}
        pointerEvents={props.active ? "auto" : "none"}
        importantForAccessibility={props.active ? "auto" : "no-hide-descendants"}
        accessibilityElementsHidden={!props.active}
      >
        {props.renderTab(props.tab)}
      </FadePane>
    </NativeWorkspaceTabActivityContext>
  );
}
