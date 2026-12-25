import { T } from "gt-react-native";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, View, type LayoutChangeEvent, type ViewInstance } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { EdgeFade } from "../../components/ui/EdgeFade";

const FOLDED_HEIGHT = 176;
const MAX_CACHED_FOLD_DECISIONS = 500;

// Fold only when opening at least doubles what is on screen, matching web's useTallEnoughToFold.
const isTallEnoughToFold = (height: number) => height >= FOLDED_HEIGHT * 2;

// Remember fold decisions per message and layout geometry so remounted rows start at their final
// folded height (including the toggle button) instead of shifting scroll when re-entering view.
const foldDecisionCache = new Map<string, boolean>();

interface FoldMeasurement {
  readonly cacheKey: string | null;
  readonly tallEnough: boolean | undefined;
}

function recordFoldHeight(
  cacheKey: string | null,
  widthBucket: number,
  width: number,
  height: number,
  setMeasurement: (updater: (previous: FoldMeasurement) => FoldMeasurement) => void,
): void {
  if (!Number.isFinite(height) || height <= 0) return;
  const nextTallEnough = isTallEnoughToFold(height);
  // A row laid out wider than its key's width still gets its fold; only the cache skips it.
  if (cacheKey !== null && width <= widthBucket + 2) {
    if (!foldDecisionCache.has(cacheKey) && foldDecisionCache.size >= MAX_CACHED_FOLD_DECISIONS) {
      const oldestKey = foldDecisionCache.keys().next().value;
      if (oldestKey !== undefined) foldDecisionCache.delete(oldestKey);
    }
    foldDecisionCache.set(cacheKey, nextTallEnough);
  }
  setMeasurement((previous) =>
    previous.cacheKey === cacheKey && previous.tallEnough === nextTallEnough
      ? previous
      : { cacheKey, tallEnough: nextTallEnough },
  );
}

export function CollapsibleUserMessageBody(props: {
  readonly foldKey: string | null;
  readonly availableWidth: number;
  readonly typographyKey: string;
  readonly collapsible: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly bubbleColor: string;
  readonly children: ReactNode;
}) {
  const contentRef = useRef<ViewInstance>(null);
  const widthBucket =
    Number.isFinite(props.availableWidth) && props.availableWidth > 0
      ? Math.round(props.availableWidth)
      : 0;
  const cacheKey =
    props.foldKey !== null && widthBucket > 0
      ? `${props.foldKey}\0${widthBucket}\0${props.typographyKey}`
      : null;
  const cachedDecision = cacheKey !== null ? foldDecisionCache.get(cacheKey) : undefined;
  const [measurement, setMeasurement] = useState<FoldMeasurement>({
    cacheKey,
    tallEnough: cachedDecision,
  });
  const tallEnough = measurement.cacheKey === cacheKey ? measurement.tallEnough : cachedDecision;
  const canCollapse = props.collapsible && tallEnough === true;
  const collapsed = canCollapse && !props.expanded;
  // Clip unmeasured and folded bodies at FOLDED_HEIGHT with overflow: "scroll" so Yoga clips the
  // outer box without constraining the child's main-axis height; rows never unfold then shrink.
  const clipped = props.collapsible && !props.expanded && tallEnough !== false;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the fold depends on the rendered height; measuring before paint avoids one unfolded frame
  useLayoutEffect(() => {
    if (!props.collapsible || tallEnough !== undefined) return;
    const rect = contentRef.current?.getBoundingClientRect();
    if (rect !== undefined) {
      recordFoldHeight(cacheKey, widthBucket, rect.width, rect.height, setMeasurement);
    }
  }, [cacheKey, props.collapsible, tallEnough, widthBucket]);

  return (
    <View>
      {/* A new body clips for one commit. Android can collapse this view between its creation and
          the next commit, then mount into a view it already deleted. */}
      <View
        collapsable={false}
        style={clipped ? { maxHeight: FOLDED_HEIGHT, overflow: "scroll" } : undefined}
      >
        <View
          ref={contentRef}
          onLayout={(event: LayoutChangeEvent) => {
            if (!props.collapsible) return;
            const { height, width } = event.nativeEvent.layout;
            recordFoldHeight(cacheKey, widthBucket, width, height, setMeasurement);
          }}
        >
          {props.children}
        </View>
        {collapsed ? (
          <EdgeFade
            edge="bottom"
            color={props.bubbleColor}
            className="absolute inset-x-0 bottom-0 h-7"
          />
        ) : null}
      </View>
      {canCollapse ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: props.expanded }}
          onPress={props.onToggle}
          // The label sits as far from the bubble's edge as the text above it. The slop keeps the
          // touch target at 44.
          hitSlop={8}
          className="-mb-1 mt-1 min-h-7 items-end justify-center active:opacity-70"
        >
          <Text className="font-t3-medium text-xs text-user-bubble-foreground-muted">
            {props.expanded ? <T>Show less</T> : <T>Show full message</T>}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
