import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useMobileMotion } from "../../components/ui/Motion";
import { RowPressable } from "../../components/ui/RowPressable";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_TRANSITION } from "../../lib/easing";
import { TranscriptBody, TranscriptCaret } from "./work-log-layout";

export function FoldedMessageCard(props: {
  label: string;
  summary: string;
  automation?: boolean;
  titled?: boolean;
  width?: number;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const gt = useGT();
  const { reduced } = useMobileMotion();
  const hide = props.expanded && !props.titled;
  return (
    <View
      className="overflow-hidden rounded-[14px] border border-border bg-card/70"
      style={{ width: props.width ?? "100%", maxWidth: 560 }}
    >
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ label: props.label }}: ${{ summary: props.summary }}`}
        accessibilityState={{ expanded: props.expanded }}
        accessibilityHint={
          props.expanded ? gt`Double tap to hide the message.` : gt`Double tap to show the message.`
        }
        onPress={() => {
          void Haptics.selectionAsync();
          props.onToggle();
        }}
        interactionClassName="bg-subtle"
        className="min-h-[48px] flex-row items-center gap-[8px] px-[12px]"
      >
        <View className="size-[24px] items-center justify-center rounded-[7px] bg-foreground/10">
          <SymbolView
            name={props.automation ? "calendar.badge.clock" : "bubble.left.and.bubble.right"}
            size={14}
            tintColorClassName="accent-foreground-muted"
          />
        </View>
        <Text numberOfLines={1} className="max-w-[45%] shrink font-t3-medium text-sm">
          {props.label}
        </Text>
        <Animated.View
          style={{
            flex: 1,
            minWidth: 0,
            opacity: hide ? 0 : 1,
            transitionProperty: "opacity",
            transitionDuration: reduced ? 0 : hide ? 100 : 140,
            // The same words stand below while the card closes, so they leave there first.
            transitionDelay: hide || reduced ? 0 : MOBILE_MOTION.adjust,
            transitionTimingFunction: MOBILE_TRANSITION.enter,
          }}
        >
          <Text numberOfLines={1} className="text-sm text-foreground-muted">
            {props.summary}
          </Text>
        </Animated.View>
        <TranscriptCaret expanded={props.expanded} />
      </RowPressable>
      <TranscriptBody open={props.expanded}>
        <View
          style={{
            paddingStart: (props.width ?? 0) < 480 ? 12 : 44,
            paddingEnd: 12,
            paddingBottom: 6,
          }}
        >
          {props.children}
          {props.footer}
        </View>
      </TranscriptBody>
    </View>
  );
}
