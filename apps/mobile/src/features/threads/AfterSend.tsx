import { useEffect, useState, type ReactNode } from "react";
import Animated from "react-native-reanimated";

import { MOBILE_MOTION } from "../../lib/designTokens";

const JUST_SENT_MS = 1_500;

const FADE_BEHIND_BUBBLE = {
  transitionProperty: "opacity",
  transitionDuration: MOBILE_MOTION.adjust,
  transitionDelay: MOBILE_MOTION.enter,
} as const;

/** What a send adds around its bubble. It fades in once the bubble has flown past. */
export function AfterSend(props: {
  readonly sentAt: string;
  readonly className?: string;
  /** Fades in late after a step too, so a wait that ends at once does not flash. */
  readonly wait?: boolean;
  readonly children: ReactNode;
}) {
  const [late] = useState(() => props.wait || Date.now() - Date.parse(props.sentAt) < JUST_SENT_MS);
  const [shown, setShown] = useState(!late);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/set-state-in-effect -- The fade starts from one zero-opacity commit so the new send does not flash.
  useEffect(() => setShown(true), []);
  return (
    <Animated.View
      className={props.className}
      style={late ? { opacity: shown ? 1 : 0, ...FADE_BEHIND_BUBBLE } : undefined}
    >
      {props.children}
    </Animated.View>
  );
}
