import { useGT } from "gt-react-native";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, View, Dimensions, type ViewInstance } from "react-native";
import Animated, {
  FadeIn,
  useSharedValue,
  useAnimatedStyle,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { useMobileMotion } from "../../components/ui/Motion";
import { SymbolView } from "../../components/ui/AppSymbol";
import { MOBILE_EASING } from "../../lib/easing";
import {
  agentAccepted,
  receiptPosition,
  RECEIPT_SIZE,
  RECEIPT_ENTER_MS,
  RECEIPT_VISIBLE_MS,
  type SendPresentation,
} from "./send-presentation";

export function ResponseArrival({ index, children }: { index: number; children: ReactNode }) {
  const progress = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Run once on the UI thread when this response cell first mounts.
  useLayoutEffect(() => {
    progress.set(
      withDelay(index * 30, withTiming(1, { duration: 150, easing: MOBILE_EASING.enter })),
    );
  }, [index, progress]);
  const style = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ translateY: 4 * (1 - progress.get()) }],
  }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

// A busy transcript can spend several hundred milliseconds mounting a confirmed row.
// Start the lifetime at the mark's first layout, and keep that deadline across reflows.
export function ReceiptMark({ label }: { label: string }) {
  const { reduced } = useMobileMotion();
  const [visible, setVisible] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the layout timer if the receipt leaves with its cell.
  useLayoutEffect(() => () => clearTimeout(timer.current), []);
  if (!visible) return null;
  return (
    <Animated.View
      entering={reduced ? undefined : FadeIn.duration(RECEIPT_ENTER_MS).easing(MOBILE_EASING.enter)}
      onLayout={() => {
        if (timer.current !== undefined) return;
        AccessibilityInfo.announceForAccessibility(label);
        timer.current = setTimeout(() => setVisible(false), RECEIPT_VISIBLE_MS);
      }}
    >
      <SymbolView name="checkmark" size={RECEIPT_SIZE} tintColorClassName="accent-success" />
    </Animated.View>
  );
}

export function AgentReceipt({
  sends,
  message,
  lastLineCenter,
}: {
  lastLineCenter?: number;
  sends: SendPresentation;
  message: Parameters<typeof agentAccepted>[0];
}) {
  const gt = useGT();
  const label = gt`Received by agent`;
  const accepted = agentAccepted(message);
  const ready = useSyncExternalStore(sends.subscribe, () => {
    const attempt = sends.get(message.id);
    return !!attempt && attempt.phase !== "flying" && !attempt.consumed;
  });
  const slot = useRef<ViewInstance>(null);
  const [shown, setShown] = useState<string>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Consume once, on a placement that actually intersects this feed.
  useLayoutEffect(() => {
    if (!accepted || !ready) return;
    const inspect = () => {
      const rect = slot.current?.getBoundingClientRect();
      const clip = sends.viewport?.();
      if (
        !rect ||
        !clip ||
        rect.width <= 0 ||
        rect.height <= 0 ||
        rect.right <= 0 ||
        rect.left >= Dimensions.get("window").width ||
        rect.bottom <= clip.top ||
        rect.top >= Math.min(clip.bottom, sends.composerTop?.() ?? clip.bottom)
      )
        return;
      if (sends.consume(message.id)) setShown(message.id);
    };
    inspect();
    if (!sends.get(message.id)?.consumed) return sends.onPlacement(inspect);
  }, [accepted, message.id, ready, sends]);
  return (
    <View
      ref={slot}
      onLayout={ready ? () => sends.placed() : undefined}
      collapsable={false}
      accessible={accepted}
      accessibilityLabel={accepted ? label : undefined}
      pointerEvents="none"
      style={{
        position: "absolute",
        ...receiptPosition(lastLineCenter),
        width: RECEIPT_SIZE,
        height: RECEIPT_SIZE,
      }}
    >
      {shown === message.id && accepted ? <ReceiptMark key={message.id} label={label} /> : null}
    </View>
  );
}
