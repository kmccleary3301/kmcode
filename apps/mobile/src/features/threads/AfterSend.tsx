import { useLayoutEffect, useEffect, useState, type ReactNode } from "react";
import Animated from "react-native-reanimated";

import { FADE_OUT, useMobileMotion } from "../../components/ui/Motion";
import { MOBILE_TRANSITION } from "../../lib/easing";
import { MOBILE_MOTION } from "../../lib/designTokens";

const JUST_SENT_MS = 1_500;

const FADE_BEHIND_BUBBLE = {
  transitionProperty: "opacity",
  transitionDuration: MOBILE_MOTION.enter,
  transitionTimingFunction: MOBILE_TRANSITION.arrive,
} as const;

/** What a send adds around its bubble. It fades in once the bubble has flown past. */
export function AfterSend(props: {
  readonly sentAt: string;
  readonly className?: string;
  /** Fades in late after a step too, so a wait that ends at once does not flash. */
  readonly wait?: boolean;
  readonly onShown?: () => void;
  readonly children: ReactNode;
}) {
  const { onShown } = props;
  const { reduced } = useMobileMotion();
  const [late] = useState(() => props.wait || Date.now() - Date.parse(props.sentAt) < JUST_SENT_MS);
  const [shown, setShown] = useState(!late);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The fade starts from one zero-opacity commit so the new send does not flash.
  useEffect(() => {
    if (!late || reduced) {
      // oxlint-disable-next-line react/set-state-in-effect -- Start the reduced fade from its committed hidden state.
      setShown(true);
      return;
    }
    // A thinking row may vanish in the next packet. Give it an exit only once visible.
    const timer = setTimeout(() => setShown(true), MOBILE_MOTION.exit);
    return () => clearTimeout(timer);
  }, [late, reduced]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only waits which actually made it to the screen have a label to hand off.
  useLayoutEffect(() => {
    if (shown) onShown?.();
  }, [shown, onShown]);
  return (
    <Animated.View
      className={props.className}
      exiting={props.wait && shown && !onShown ? FADE_OUT : undefined}
      style={
        late
          ? {
              opacity: shown ? 1 : 0,
              ...FADE_BEHIND_BUBBLE,
              ...(reduced ? { transitionDuration: MOBILE_MOTION.adjust } : {}),
            }
          : undefined
      }
    >
      {props.children}
    </Animated.View>
  );
}
