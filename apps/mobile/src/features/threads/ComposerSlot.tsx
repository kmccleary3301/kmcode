import { useEffect, useState, type Ref, type ReactNode } from "react";
import { Platform, type ViewInstance } from "react-native";
import Animated from "react-native-reanimated";

import { MOBILE_MOTION } from "../../lib/designTokens";
import { MOBILE_TRANSITION } from "../../lib/easing";

// A card takes a few frames to draw. Without this wait nothing would stand there meanwhile.
const CARD_DRAWS_MS = 60;

/**
 * Holds the composer, which gives its place to a question and to some other cards. It keeps its
 * state while hidden. On Android it stays in place until the card has drawn, then fades.
 */
export function ComposerSlot({
  hidden,
  children,
  edge,
}: {
  hidden: boolean;
  children: ReactNode;
  edge?: Ref<ViewInstance>;
}) {
  const [gone, setGone] = useState(hidden);
  if (gone && !hidden) setGone(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the composer out of the layout once it has faded
  useEffect(() => {
    if (!hidden) return;
    const timer = setTimeout(() => setGone(true), CARD_DRAWS_MS + MOBILE_MOTION.exit);
    return () => clearTimeout(timer);
  }, [hidden]);
  const fades = Platform.OS === "android" && !gone;

  return (
    <Animated.View
      ref={edge}
      collapsable={false}
      needsOffscreenAlphaCompositing
      pointerEvents={hidden ? "none" : "auto"}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      style={[
        {
          opacity: hidden ? 0 : 1,
          transitionProperty: "opacity",
          transitionDelay: hidden ? CARD_DRAWS_MS : 0,
          transitionDuration: hidden ? MOBILE_MOTION.exit : MOBILE_MOTION.enter,
          transitionTimingFunction: MOBILE_TRANSITION.arrive,
        },
        !hidden
          ? undefined
          : fades
            ? { position: "absolute", bottom: 0, left: 0, right: 0 }
            : { display: "none" },
      ]}
    >
      {children}
    </Animated.View>
  );
}
