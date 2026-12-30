import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { MarkdownReveals } from "../../native/markdownReveal";
import Animated from "react-native-reanimated";

import { FADE_OUT, useMobileMotion } from "../../components/ui/Motion";
import { MOBILE_TRANSITION } from "../../lib/easing";
import { MOBILE_MOTION } from "../../lib/designTokens";
import type { SendPresentation } from "./send-presentation";

const noReveals = () => () => {};

/** The next step mostly comes within this. A wait that shows sooner is a flash between two steps. */
const WAIT_MS = 400;
/** A provider that starts within this goes straight to its thinking, without its name in between. */
const STARTING_WAIT_MS = 900;

const FADE_BEHIND_BUBBLE = {
  transitionProperty: "opacity",
  transitionDuration: MOBILE_MOTION.enter,
  transitionTimingFunction: MOBILE_TRANSITION.arrive,
} as const;

/** A message's time and actions. They keep their room, and come up once its bubble has landed. */
export function SentReceipt(props: {
  readonly sends: SendPresentation;
  readonly id: string;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const { sends, id } = props;
  const { reduced } = useMobileMotion();
  const flying = useSyncExternalStore(
    sends.subscribe,
    () => (sends.get(id)?.phase ?? "open") !== "open",
  );
  const [late] = useState(flying);
  return (
    <Animated.View
      className={props.className}
      pointerEvents={flying ? "none" : "auto"}
      importantForAccessibility={flying ? "no-hide-descendants" : "auto"}
      accessibilityElementsHidden={flying}
      style={
        late && !reduced
          ? {
              opacity: flying ? 0 : 1,
              ...FADE_BEHIND_BUBBLE,
              transitionDuration: MOBILE_MOTION.swap,
            }
          : undefined
      }
    >
      {props.children}
    </Animated.View>
  );
}

/**
 * False while "Thinking" would take room under a reply that just ended. Most of those replies end
 * their run too, and the page would rise and fall for words nobody sees.
 */
export function useWaitDue(reply: string | null, runId: RunId | null, reveals: MarkdownReveals) {
  const [due, setDue] = useState(reply);
  const opening = useSyncExternalStore(
    reveals.subscribe,
    () => reply !== null && reveals.active(runId),
  );
  const held = reply !== null && reply !== due;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only the clock knows whether the reply was the end.
  useEffect(() => {
    if (!held || opening) return;
    const timer = setTimeout(() => setDue(reply), WAIT_MS);
    return () => clearTimeout(timer);
  }, [held, opening, reply]);
  return !held;
}

/** What a send adds around its bubble. It fades in once the bubble has flown past. */
export function AfterSend(props: {
  readonly immediate?: boolean;
  readonly className?: string;
  /** Fades in late after a step too, so a wait that ends at once does not flash. */
  readonly wait?: boolean;
  /** The wait would name a provider that is still starting. */
  readonly starting?: boolean;
  /** The wait already happened, out of the list. */
  readonly due?: boolean;
  readonly runId?: RunId | null;
  readonly reveals?: MarkdownReveals | null;
  readonly onShown?: () => void;
  readonly children: ReactNode;
}) {
  const { onShown, reveals, runId } = props;
  const { reduced } = useMobileMotion();
  const [late] = useState(() => !props.immediate && !reduced && props.wait === true);
  const [shown, setShown] = useState(!late);
  const since = useRef<number | null>(null);
  const wait = props.due ? 0 : props.starting ? STARTING_WAIT_MS : WAIT_MS;
  // Measure the wait immediately. A paragraph can still gain lines while the native
  // renderer drains it. Only show this slot once those lines have their final height.
  const opening = useSyncExternalStore(
    reveals?.subscribe ?? noReveals,
    () => !shown && !!reveals?.active(runId ?? null),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The fade starts from one zero-opacity commit so the new send does not flash.
  useEffect(() => {
    if (shown) return;
    if (opening) {
      since.current = null;
      return;
    }
    if (!late || reduced) {
      // oxlint-disable-next-line react/set-state-in-effect -- Start the reduced fade from its committed hidden state.
      setShown(true);
      return;
    }
    // A thinking row may vanish in the next packet. Give it an exit only once visible.
    const from = since.current ?? performance.now();
    since.current = from;
    const timer = setTimeout(() => setShown(true), from + wait - performance.now());
    return () => clearTimeout(timer);
  }, [late, reduced, opening, shown, wait]);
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
              ...(reduced ? { transitionDuration: 0 } : {}),
            }
          : undefined
      }
    >
      {props.children}
    </Animated.View>
  );
}
