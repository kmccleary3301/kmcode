import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Modal, StyleSheet, View } from "react-native";
import {
  GestureDetector,
  GestureHandlerRootView,
  GestureStateManager,
  type GestureTouchEvent,
  useExclusiveGestures,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaFrame } from "react-native-safe-area-context";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { MOBILE_EASING, MOBILE_SPRING } from "../../lib/easing";
import { MOBILE_MOTION } from "../../lib/designTokens";
import {
  findPresentationSource,
  PictureTwin,
  showPresentationSource,
  type PresentationFrame,
} from "../../lib/presentationSources";
import { useStableCallback } from "../../lib/useStableCallback";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { useMobileMotion } from "./Motion";

const MAX_ZOOM = 6;
const TAP_ZOOM = 2.5;
/** The picture as it was sampled for the screen turns soft above this. */
const SHARP_ZOOM = 1.4;
const PAGE_GAP = 24;
/** The rest of the flight is too little to see. */
const LANDED = 0.985;
const PICTURE_RADIUS = 12;
/** How dark the page behind is before the viewer's own header shows over it. */
const COVERED = 0.85;
/** The page goes dark and comes back a little slower than the picture travels. */
const GROUND_MS = 260;
/** A picture crosses most of the screen, so it takes longer than the app's small moves. */
const FLY = {
  open: { ...MOBILE_SPRING.open, stiffness: 196, damping: 28 },
  // It is home for the eye a little before it rests, and until then the page takes no touch.
  close: { ...MOBILE_SPRING.close, stiffness: 324, damping: 36, energyThreshold: 3e-5 },
} as const;
/** How far a picture is dragged before the header is gone and the page starts to show. */
const HEADER_GONE = 48;
/** A picture that is not on the page and loads for longer than this lets the viewer open first. */
const FLIGHT_WAIT_MS = 160;
const LEAVE_DISTANCE = 110;
const LEAVE_SPEED = 900;
const TURN_SPEED = 500;
/** A finger that goes further than this drags. */
const TAP_SLOP = 8;
/** Two taps of a thumb rarely land on the same spot. */
const TAP_SPREAD = 48;
const TAP_PAUSE_MS = 250;
/** How far the second tap of a double tap is dragged to see everything twice as large. */
const HOLD_DOUBLES = 110;
/** The header and what stands at the foot leave a video alone after this. */
const CHROME_REST_MS = 3000;

export interface Size {
  readonly width: number;
  readonly height: number;
}

interface Twin extends Size {
  readonly id: number;
  readonly tag: number;
}

export interface ViewerPageProps {
  readonly index: number;
  readonly screen: Size;
  readonly motion: ViewerMotion;
  readonly sharp: boolean;
  readonly late: boolean;
  readonly twin: Twin | null;
  readonly flies: boolean;
  readonly onReady: (index: number, size: Size | null) => void;
}

/** What a drag to the side does where there is no other page to turn to. */
interface ViewerSlide {
  readonly start: () => void;
  /** How far the finger is from where it began, in widths of the screen. */
  readonly move: (by: number) => void;
  readonly end: () => void;
}

interface MediaViewerProps {
  readonly items: readonly {
    readonly name?: string | undefined;
    readonly sourceIdentifier?: string | undefined;
  }[];
  readonly initialIndex: number;
  readonly renderPage: (page: ViewerPageProps) => ReactNode;
  readonly renderHeader: (index: number, close: () => void, last: number | undefined) => ReactNode;
  readonly footer?: ReactNode;
  readonly slide?: ViewerSlide;
  /** Set while the header and footer may leave by themselves. A new value starts the wait again. */
  readonly restKey?: string | null;
  /** What came along from the page has reached its place. */
  readonly onLanded?: () => void;
  readonly onLeave?: () => void;
  readonly onRequestClose: () => void;
}

const mix = (from: number, to: number, amount: number) => {
  "worklet";
  return from + (to - from) * amount;
};

/** How far a picture can move before its edge comes inside the screen. */
const slack = (size: number, scale: number, screen: number) => {
  "worklet";
  return Math.max(0, (size * scale - screen) / 2);
};

const within = (value: number, limit: number) => {
  "worklet";
  return Math.min(Math.max(value, -limit), limit);
};

/** What a drag leaves of the dark behind a picture. */
const undragged = (y: number, screen: number) => {
  "worklet";
  return 1 - Math.min(Math.max(Math.abs(y) - HEADER_GONE, 0) / (screen * 0.7), 1);
};

/** The middle of two fingers that pinch stands still, which looks like a tap. */
const failWithTwoFingers = (event: GestureTouchEvent) => {
  "worklet";
  if (event.numberOfTouches > 1) GestureStateManager.fail(event.handlerTag);
};

/** A drag past the ends of the zoom still moves the picture, but never far. */
const stretch = (scale: number) => {
  "worklet";
  if (scale < 1) return 1 - (1 - scale) * 0.3;
  return scale > MAX_ZOOM ? MAX_ZOOM * (1 + 0.15 * (1 - MAX_ZOOM / scale)) : scale;
};

function fit(picture: Size | null, screen: Size): Size {
  if (picture === null) return screen;
  const scale = Math.min(screen.width / picture.width, screen.height / picture.height);
  return { width: picture.width * scale, height: picture.height * scale };
}

/** What moves the page in front. All of it lives on the UI thread. */
function useViewerMotion() {
  return {
    active: useSharedValue(0),
    /** 0 where the picture stands on the page, 1 full screen. */
    progress: useSharedValue(0),
    /** How much of the page behind is covered, before the drag that thins it. */
    ground: useSharedValue(0),
    /** The ground keeps what the drag left of it, and clears from there. */
    clearing: useSharedValue(false),
    origin: useSharedValue<PresentationFrame | null>(null),
    scale: useSharedValue(1),
    x: useSharedValue(0),
    y: useSharedValue(0),
    dragX: useSharedValue(0),
    dragY: useSharedValue(0),
    strip: useSharedValue(0),
    chrome: useSharedValue(1),
    leaving: useSharedValue(false),
  };
}

export type ViewerMotion = ReturnType<typeof useViewerMotion>;

/** Where a page stands, and the frame that grows out of the page behind and goes back to it. */
export function ViewerFrame(props: {
  readonly page: ViewerPageProps;
  readonly size: Size | null;
  /** The frame has something in it. */
  readonly drawn: boolean;
  readonly shown: boolean;
  /** Stands in for a file that cannot be shown. */
  readonly missing?: ReactNode;
  readonly children?: ReactNode;
}) {
  const { index, screen, motion, twin, flies } = props.page;
  const box = fit(props.size, screen);
  const frameStyle = useAnimatedStyle(() => {
    if (motion.active.get() !== index) return { opacity: 1, borderRadius: 0, transform: [] };
    const progress = motion.progress.get();
    const origin = motion.origin.get();
    const scale = motion.scale.get();
    const x = motion.x.get() + motion.dragX.get();
    const y = motion.y.get() + motion.dragY.get();
    if (!origin) {
      const rest = (flies ? mix(0.94, 1, progress) : 1) * scale;
      return {
        opacity: progress,
        borderRadius: 0,
        transform: [{ translateX: x }, { translateY: y }, { scaleX: rest }, { scaleY: rest }],
      };
    }
    const scaleX = mix(origin.width / box.width, 1, progress);
    const scaleY = mix(origin.height / box.height, 1, progress);
    const fromX = origin.x + origin.width / 2 - screen.width / 2;
    const fromY = origin.y + origin.height / 2 - screen.height / 2;
    return {
      opacity: 1,
      borderRadius: (PICTURE_RADIUS * (1 - Math.min(progress, 1))) / Math.max(scaleX, scaleY),
      transform: [
        { translateX: mix(fromX, 0, progress) + x },
        { translateY: mix(fromY, 0, progress) + y },
        { scaleX: scaleX * scale },
        { scaleY: scaleY * scale },
      ],
    };
  });
  // The frame takes the shape of the copy on the page, which can be cropped. The picture never bends.
  const pictureStyle = useAnimatedStyle(() => {
    const origin = motion.active.get() === index ? motion.origin.get() : null;
    if (!origin) return { transform: [] };
    const progress = motion.progress.get();
    const scaleX = mix(origin.width / box.width, 1, progress);
    const scaleY = mix(origin.height / box.height, 1, progress);
    const cover = Math.max(scaleX, scaleY);
    return { transform: [{ scaleX: cover / scaleX }, { scaleY: cover / scaleY }] };
  });

  return (
    <View
      style={{
        position: "absolute",
        left: index * (screen.width + PAGE_GAP),
        width: screen.width,
        height: screen.height,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {!props.drawn || props.missing ? null : (
        <Animated.View style={[box, { overflow: "hidden" }, frameStyle]}>
          <Animated.View style={[StyleSheet.absoluteFill, pictureStyle]}>
            {twin ? <PictureTwin picture={twin.id} style={StyleSheet.absoluteFill} /> : null}
            {props.children}
          </Animated.View>
        </Animated.View>
      )}
      {props.missing ??
        (props.shown ? null : (
          <View
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            className="items-center justify-center"
          >
            <DelayedIndicator />
          </View>
        ))}
    </View>
  );
}

/** A picture from the cache is up before anyone needs to be told that it loads. */
function DelayedIndicator() {
  const [due, setDue] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one timer for the loading mark
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), FLIGHT_WAIT_MS * 2);
    return () => clearTimeout(timer);
  }, []);
  return due ? <AppActivityIndicator color="#ffffff" /> : null;
}

/**
 * Pictures and videos over the whole screen. The one tapped grows out of its place on the page and
 * goes back to it, a swipe to the side turns to the next, and a drag up or down carries it away.
 */
export function MediaViewer(props: MediaViewerProps) {
  const { items, slide, restKey, onLanded } = props;
  const screen = useSafeAreaFrame();
  const { reduced } = useMobileMotion();
  const motion = useViewerMotion();
  const [page, setPage] = useState(props.initialIndex);
  const [lastPage, setLastPage] = useState<number>();
  const [sharp, setSharp] = useState(false);
  const [late, setLate] = useState(false);
  // Undefined until the page below has been asked for the picture that was tapped.
  const [twin, setTwin] = useState<Twin | null | undefined>(reduced ? null : undefined);
  const [presented, setPresented] = useState(false);
  const sizes = useRef(new Map<number, Size>());
  const concealed = useRef<number | null>(null);
  const phase = useRef<"opening" | "open" | "closing">("opening");
  const pitch = screen.width + PAGE_GAP;
  const box = useSharedValue<Size>(screen);

  const land = useStableCallback(() => onLanded?.());
  useAnimatedReaction(
    () => motion.progress.get() > LANDED && !motion.leaving.get(),
    (landed, before) => {
      if (landed && !before) scheduleOnRN(land);
    },
  );

  const find = (index: number, copy = false) =>
    reduced ? null : findPresentationSource(items[index]?.sourceIdentifier, copy);
  /** While its full-screen copy is up, the picture leaves a gap on the page. */
  const conceal = useStableCallback((tag: number | null) => {
    if (tag === concealed.current) return;
    if (concealed.current !== null) showPresentationSource(concealed.current, true);
    if (tag !== null) showPresentationSource(tag, false);
    concealed.current = tag;
  });
  const settle = (value: SharedValue<number>, to: number, done?: () => void) => {
    const finished = done
      ? (ended?: boolean) => {
          "worklet";
          if (ended) scheduleOnRN(done);
        }
      : undefined;
    value.set(
      reduced
        ? withTiming(to, { duration: MOBILE_MOTION.adjust, easing: MOBILE_EASING.enter }, finished)
        : withSpring(to, to === 0 ? FLY.close : FLY.open, finished),
    );
  };
  const cover = (to: 0 | 1) => {
    const reach = screen.height;
    scheduleOnUI(() => {
      if (to === 0) motion.ground.set(motion.ground.get() * undragged(motion.dragY.get(), reach));
      motion.clearing.set(to === 0);
      motion.ground.set(withTiming(to, { duration: GROUND_MS, easing: MOBILE_EASING.appear }));
    });
  };
  const open = useStableCallback((tag: number | null) => {
    if (phase.current !== "opening") return;
    phase.current = "open";
    settle(motion.progress, 1);
    cover(1);
    // The copy has to be on the screen before the picture under it goes.
    if (tag !== null) requestAnimationFrame(() => phase.current === "open" && conceal(tag));
  });
  const onReady = useStableCallback((index: number, size: Size | null) => {
    if (size) sizes.current.set(index, size);
    if (index !== page) return;
    if (size) box.set(fit(size, screen));
    if (twin === null) open(null);
  });
  const take = useStableCallback(async () => {
    motion.active.set(props.initialIndex);
    const found = await find(props.initialIndex, true);
    const picture = found?.picture;
    if (!found || !picture) return setTwin(null);
    motion.origin.set(found);
    setTwin({ ...picture, tag: found.tag });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- places the first page, takes the picture that was tapped along, and gives it back
  useEffect(() => {
    void take();
    return () => conceal(null);
  }, [conceal, take]);
  /** A swipe moves the strip itself; this keeps the page in front when the screen turns. */
  const place = useStableCallback((width: number, height: number) => {
    motion.strip.set(-page * (width + PAGE_GAP));
    const size = sizes.current.get(page);
    if (size) box.set(fit(size, { width, height }));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the strip lives on the UI thread
  useEffect(() => place(screen.width, screen.height), [place, screen.width, screen.height]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the flight starts once the window is up and the copy is drawn in it
  useEffect(() => {
    if (!presented || twin === undefined) return;
    if (twin) {
      const frame = requestAnimationFrame(() => open(twin.tag));
      return () => cancelAnimationFrame(frame);
    }
    const timer = setTimeout(() => {
      if (phase.current !== "opening") return;
      setLate(true);
      open(null);
    }, FLIGHT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [open, presented, twin]);

  const finish = () => {
    conceal(null);
    props.onRequestClose();
  };
  const close = useStableCallback(async () => {
    if (phase.current === "closing") return;
    phase.current = "closing";
    props.onLeave?.();
    motion.leaving.set(true);
    // The list below can have moved since, and another page can be in front.
    const found = sizes.current.has(page) ? await find(page) : null;
    conceal(found?.tag ?? null);
    motion.origin.set(found);
    settle(motion.progress, 0, finish);
    cover(0);
    // With no place to go back to it fades where the finger left it.
    if (!found) return;
    for (const value of [motion.x, motion.y, motion.dragX, motion.dragY]) settle(value, 0);
    motion.scale.set(withSpring(1, FLY.close));
  });
  /** The page shows through while the picture is dragged off it. */
  const lift = useStableCallback(async () => {
    const found = await find(page);
    if (phase.current === "open") conceal(found?.tag ?? null);
  });
  const turned = useStableCallback((index: number) => {
    if (phase.current !== "open" || index === page) return;
    conceal(null);
    motion.origin.set(null);
    setLastPage(page);
    setPage(index);
    setSharp(false);
    const size = sizes.current.get(index);
    box.set(size ? fit(size, screen) : screen);
  });
  const turnTo = (index: number) => {
    if (index < 0 || index >= items.length) return;
    motion.active.set(index);
    motion.strip.set(withSpring(-index * pitch, MOBILE_SPRING.open));
    turned(index);
  };
  const [chromeShown, setChromeShown] = useState(true);
  const setChrome = useStableCallback((shown: boolean) => {
    setChromeShown(shown);
    motion.chrome.set(
      withTiming(shown ? 1 : 0, {
        duration: shown ? MOBILE_MOTION.adjust : MOBILE_MOTION.exit,
        easing: MOBILE_EASING.enter,
      }),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a video that stops by itself brings its controls back
  useEffect(() => {
    if (restKey === null) setChrome(true);
  }, [restKey, setChrome]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one timer from the last touch of the controls
  useEffect(() => {
    if (restKey === null || restKey === undefined || !chromeShown) return;
    const timer = setTimeout(() => setChrome(false), CHROME_REST_MS);
    return () => clearTimeout(timer);
  }, [chromeShown, restKey, setChrome]);

  const mode = useSharedValue<"none" | "zoomed" | "turn" | "leave" | "hold" | "slide">("none");
  const pinching = useSharedValue(false);
  const from = useSharedValue({ x: 0, y: 0, scale: 1, focalX: 0, focalY: 0, pointers: 0 });
  const taps = useSharedValue({ count: 0, x: 0, y: 0 });
  /** The second tap of a double tap while its finger is down, and where the zoom began. */
  const hold = useSharedValue<{
    focalX: number;
    focalY: number;
    x: number;
    y: number;
    scale: number;
    travel: number;
  } | null>(null);
  const count = items.length;
  const width = screen.width;
  const height = screen.height;

  const settleZoom = (scale: number, x: number, y: number) => {
    "worklet";
    const next = Math.min(Math.max(scale, 1), MAX_ZOOM);
    const limitX = slack(box.get().width, next, width);
    const limitY = slack(box.get().height, next, height);
    motion.scale.set(withSpring(next, MOBILE_SPRING.open));
    motion.x.set(withSpring(within((x * next) / scale, limitX), MOBILE_SPRING.open));
    motion.y.set(withSpring(within((y * next) / scale, limitY), MOBILE_SPRING.open));
    scheduleOnRN(setSharp, next > SHARP_ZOOM);
  };

  const pinch = usePinchGesture({
    onActivate: (event) => {
      if (motion.leaving.get()) return;
      pinching.set(true);
      cancelAnimation(motion.x);
      cancelAnimation(motion.y);
      cancelAnimation(motion.scale);
      from.set({
        x: motion.x.get(),
        y: motion.y.get(),
        scale: motion.scale.get() / event.scale,
        focalX: event.focalX - width / 2,
        focalY: event.focalY - height / 2,
        pointers: event.numberOfPointers,
      });
    },
    onUpdate: (event) => {
      if (!pinching.get()) return;
      const focalX = event.focalX - width / 2;
      const focalY = event.focalY - height / 2;
      const scale = motion.scale.get();
      const start = from.get();
      if (event.numberOfPointers !== start.pointers) {
        // A finger that lifts moves the point between them. Go on from here.
        from.set({
          x: motion.x.get(),
          y: motion.y.get(),
          scale: scale / event.scale,
          focalX,
          focalY,
          pointers: event.numberOfPointers,
        });
        return;
      }
      const wanted = start.scale * event.scale;
      // Past either end it still follows, with less and less give.
      const next =
        wanted < 1
          ? 1 - (1 - wanted) * 0.6
          : wanted > MAX_ZOOM
            ? MAX_ZOOM + (wanted - MAX_ZOOM) * 0.2
            : wanted;
      const by = next / scale;
      // The point of the picture under the fingers stays under them.
      motion.x.set(focalX - (from.get().focalX - motion.x.get()) * by);
      motion.y.set(focalY - (from.get().focalY - motion.y.get()) * by);
      motion.scale.set(next);
      from.set({ ...start, focalX, focalY });
    },
    onDeactivate: () => {
      if (!pinching.get()) return;
      if (motion.scale.get() < 0.8) scheduleOnRN(close);
      else settleZoom(motion.scale.get(), motion.x.get(), motion.y.get());
    },
    onFinalize: () => {
      pinching.set(false);
      mode.set("none");
    },
  });

  const pan = usePanGesture({
    minDistance: TAP_SLOP,
    averageTouches: true,
    onActivate: (event) => {
      if (motion.leaving.get()) return;
      const held = hold.get();
      if (held) {
        cancelAnimation(motion.x);
        cancelAnimation(motion.y);
        cancelAnimation(motion.scale);
        hold.set({
          ...held,
          x: motion.x.get(),
          y: motion.y.get(),
          scale: motion.scale.get(),
          travel: event.translationY,
        });
        mode.set("hold");
      } else if (motion.scale.get() > 1.01) {
        cancelAnimation(motion.x);
        cancelAnimation(motion.y);
        from.set({
          ...from.get(),
          x: motion.x.get() - event.translationX,
          y: motion.y.get() - event.translationY,
        });
        mode.set("zoomed");
      } else if (Math.abs(event.velocityX) > Math.abs(event.velocityY)) {
        // The way it goes shows in its speed; how far it went counts from here.
        if (slide) {
          from.set({ ...from.get(), x: event.translationX });
          mode.set("slide");
          slide.start();
          scheduleOnRN(setChrome, true);
          return;
        }
        cancelAnimation(motion.strip);
        from.set({ ...from.get(), x: motion.strip.get() - event.translationX });
        mode.set("turn");
      } else {
        from.set({
          ...from.get(),
          x: motion.dragX.get() - event.translationX,
          y: motion.dragY.get() - event.translationY,
        });
        mode.set("leave");
        scheduleOnRN(lift);
      }
    },
    onUpdate: (event) => {
      if (pinching.get()) {
        mode.set("none");
        return;
      }
      const start = from.get();
      const held = hold.get();
      if (mode.get() === "hold" && held) {
        // Down is closer. The spot that was tapped stays where it is, as far as the edges let it.
        const next = stretch(held.scale * 2 ** ((event.translationY - held.travel) / HOLD_DOUBLES));
        const by = next / held.scale;
        const x = held.focalX - (held.focalX - held.x) * by;
        const y = held.focalY - (held.focalY - held.y) * by;
        motion.scale.set(next);
        motion.x.set(within(x, slack(box.get().width, next, width)));
        motion.y.set(within(y, slack(box.get().height, next, height)));
      } else if (mode.get() === "slide") {
        slide?.move((event.translationX - start.x) / width);
      } else if (mode.get() === "zoomed") {
        const scale = motion.scale.get();
        motion.x.set(within(start.x + event.translationX, slack(box.get().width, scale, width)));
        motion.y.set(within(start.y + event.translationY, slack(box.get().height, scale, height)));
      } else if (mode.get() === "turn") {
        const wanted = start.x + event.translationX;
        const last = -(count - 1) * pitch;
        motion.strip.set(
          wanted > 0 ? wanted * 0.35 : wanted < last ? last + (wanted - last) * 0.35 : wanted,
        );
      } else if (mode.get() === "leave") {
        const y = start.y + event.translationY;
        motion.dragX.set(start.x + event.translationX);
        motion.dragY.set(y);
        motion.scale.set(1 - Math.min(Math.abs(y) / height, 1) * 0.35);
      }
    },
    onDeactivate: (event) => {
      if (mode.get() === "hold") {
        settleZoom(motion.scale.get(), motion.x.get(), motion.y.get());
      } else if (mode.get() === "zoomed") {
        const scale = motion.scale.get();
        const limitX = slack(box.get().width, scale, width);
        const limitY = slack(box.get().height, scale, height);
        motion.x.set(withDecay({ velocity: event.velocityX, clamp: [-limitX, limitX] }));
        motion.y.set(withDecay({ velocity: event.velocityY, clamp: [-limitY, limitY] }));
      } else if (mode.get() === "turn") {
        const here = motion.active.get();
        const moved = motion.strip.get() + here * pitch;
        const by =
          Math.abs(event.velocityX) > TURN_SPEED
            ? -Math.sign(event.velocityX)
            : Math.abs(moved) > width / 2
              ? -Math.sign(moved)
              : 0;
        const next = Math.min(Math.max(here + by, 0), count - 1);
        motion.active.set(next);
        motion.strip.set(
          withSpring(-next * pitch, { ...MOBILE_SPRING.open, velocity: event.velocityX }),
        );
        if (next !== here) scheduleOnRN(turned, next);
      } else if (mode.get() === "leave") {
        const away = Math.sign(event.velocityY) === Math.sign(motion.dragY.get());
        if (
          (Math.abs(motion.dragY.get()) > LEAVE_DISTANCE &&
            (away || Math.abs(event.velocityY) < 200)) ||
          (away && Math.abs(event.velocityY) > LEAVE_SPEED)
        ) {
          scheduleOnRN(close);
        } else {
          motion.dragX.set(withSpring(0, { ...MOBILE_SPRING.open, velocity: event.velocityX }));
          motion.dragY.set(withSpring(0, { ...MOBILE_SPRING.open, velocity: event.velocityY }));
          motion.scale.set(withSpring(1, MOBILE_SPRING.open));
        }
      }
    },
    onFinalize: () => {
      if (mode.get() === "slide") slide?.end();
      mode.set("none");
      hold.set(null);
    },
  });

  const twice = useTapGesture({
    numberOfTaps: 2,
    maxDuration: 250,
    maxDelay: TAP_PAUSE_MS,
    maxDistance: TAP_SPREAD,
    onTouchesDown: (event) => {
      failWithTwoFingers(event);
      const touch = event.allTouches[0];
      if (event.numberOfTouches > 1 || !touch) return;
      const { count: before, x, y } = taps.get();
      taps.set({ count: before + 1, x: touch.x, y: touch.y });
      if (before !== 1 || Math.hypot(touch.x - x, touch.y - y) > TAP_SPREAD) return;
      const focalX = touch.x - width / 2;
      const focalY = touch.y - height / 2;
      hold.set({ focalX, focalY, x: 0, y: 0, scale: 1, travel: 0 });
    },
    onTouchesMove: (event) => {
      const touch = event.allTouches[0];
      const { x, y } = taps.get();
      if (touch && Math.hypot(touch.x - x, touch.y - y) >= TAP_SLOP) {
        GestureStateManager.fail(event.handlerTag);
      }
    },
    onFinalize: () => taps.set({ count: 0, x: 0, y: 0 }),
    onActivate: (event) => {
      if (motion.scale.get() > 1.01) {
        motion.scale.set(withSpring(1, MOBILE_SPRING.open));
        motion.x.set(withSpring(0, MOBILE_SPRING.open));
        motion.y.set(withSpring(0, MOBILE_SPRING.open));
        scheduleOnRN(setSharp, false);
        return;
      }
      const size = box.get();
      const x = (width / 2 - event.x) * (TAP_ZOOM - 1);
      const y = (height / 2 - event.y) * (TAP_ZOOM - 1);
      motion.scale.set(withSpring(TAP_ZOOM, MOBILE_SPRING.open));
      motion.x.set(withSpring(within(x, slack(size.width, TAP_ZOOM, width)), MOBILE_SPRING.open));
      motion.y.set(withSpring(within(y, slack(size.height, TAP_ZOOM, height)), MOBILE_SPRING.open));
      scheduleOnRN(setSharp, true);
    },
  });
  const once = useTapGesture({
    maxDistance: TAP_SLOP,
    onTouchesDown: failWithTwoFingers,
    onActivate: () => {
      // The first tap of a double tap whose second one is held.
      if (hold.get() === null) scheduleOnRN(setChrome, motion.chrome.get() < 0.5);
    },
  });
  const gesture = useSimultaneousGestures(pinch, pan, useExclusiveGestures(twice, once));

  const stripStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: motion.strip.get() }],
  }));
  // Two headers stand in the same place, so the page is dark whenever the viewer's own shows.
  const groundStyle = useAnimatedStyle(() => ({
    opacity:
      motion.ground.get() * (motion.clearing.get() ? 1 : undragged(motion.dragY.get(), height)),
  }));
  const chromeStyle = useAnimatedStyle(() => ({
    opacity:
      Math.max((motion.ground.get() - COVERED) / (1 - COVERED), 0) *
      motion.chrome.get() *
      (1 - Math.min(Math.abs(motion.dragY.get()) / HEADER_GONE, 1)),
    // Hidden, it must not take the taps of the picture under it.
    pointerEvents: motion.chrome.get() < 0.5 ? "none" : "auto",
  }));

  return (
    <Modal
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onShow={() => setPresented(true)}
      onRequestClose={() => void close()}
    >
      <GestureHandlerRootView style={{ flex: 1, direction: "ltr" }}>
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: "#000000" }, groundStyle]}
        />
        <GestureDetector gesture={gesture}>
          <View
            style={{ flex: 1 }}
            {...(count > 1
              ? {
                  accessible: true,
                  accessibilityRole: "adjustable" as const,
                  accessibilityLabel: items[page]?.name,
                  accessibilityValue: { min: 1, max: count, now: page + 1 },
                  accessibilityActions: [
                    { name: "increment" as const },
                    { name: "decrement" as const },
                  ],
                  onAccessibilityAction: (event) =>
                    turnTo(page + (event.nativeEvent.actionName === "increment" ? 1 : -1)),
                }
              : {})}
          >
            <Animated.View style={[StyleSheet.absoluteFill, stripStyle]}>
              {items.map((_item, index) =>
                Math.abs(index - page) > 1 ? null : (
                  // A sibling can get its address later; the page stays as it is.
                  // oxlint-disable-next-line react/no-array-index-key
                  <Fragment key={index}>
                    {props.renderPage({
                      index,
                      screen,
                      motion,
                      sharp: sharp && index === page,
                      late,
                      twin: index === props.initialIndex ? (twin ?? null) : null,
                      flies: !reduced,
                      onReady,
                    })}
                  </Fragment>
                ),
              )}
            </Animated.View>
          </View>
        </GestureDetector>
        <Animated.View style={[{ position: "absolute", top: 0, left: 0, right: 0 }, chromeStyle]}>
          {props.renderHeader(page, () => void close(), lastPage)}
        </Animated.View>
        {props.footer ? (
          <Animated.View
            style={[{ position: "absolute", bottom: 0, left: 0, right: 0 }, chromeStyle]}
          >
            {props.footer}
          </Animated.View>
        ) : null}
      </GestureHandlerRootView>
    </Modal>
  );
}
