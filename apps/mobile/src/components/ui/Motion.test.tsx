// oxlint-disable t3code/no-mock-soup-in-tests -- react-native, react-native-reanimated, and react-native-worklets have no test build; these tests verify motion timing and reversals.
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ReceiptMark } from "../../features/threads/SendFeedback";
import { AfterSend } from "../../features/threads/AfterSend";
import { MarkdownReveals } from "../../native/markdownReveal";
import { MOBILE_MOTION } from "../../lib/designTokens";
import { ListCell, ListDepartures, useListArrivals } from "./ListMotion";
import { Arrive, MotionSwap, useMobileMotion } from "./Motion";

const motion = vi.hoisted(() => ({
  announce: vi.fn(),
  duration: 200,
  reduced: false,
  measure: undefined as undefined | ((height: number) => void),
  timings: [] as number[],
  delays: [] as number[],
  exits: [] as (() => void)[],
}));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useMobilePresentation: () => ({ duration: motion.duration }),
}));
vi.mock("../../lib/appState", () => ({ useReduceMotionEnabled: () => motion.reduced }));
vi.mock("../../lib/easing", () => ({
  MOBILE_EASING: { move: "move", arrive: "arrive" },
  MOBILE_TRANSITION: {},
}));
vi.mock("gt-react-native", () => ({ useGT: () => String.raw }));
vi.mock("./AppSymbol", () => ({ SymbolView: () => <span>check</span> }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: motion.announce },
  View: "div",
  Platform: { OS: "android", Version: 36 },
  TurboModuleRegistry: { get: () => null },
}));
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (fn: (id: string) => void, id: string) => fn(id),
}));
vi.mock("react-native-reanimated", async () => {
  const { useState } = await import("react");
  const fade = {
    duration: () => fade,
    delay: () => fade,
    easing: () => fade,
    reduceMotion: () => fade,
  };
  return {
    default: {
      View: ({
        children,
        "aria-hidden": hidden,
        onLayout,
      }: {
        children: ReactNode;
        "aria-hidden"?: boolean;
        onLayout?: (event: { nativeEvent: { layout: { height: number } } }) => void;
      }) => {
        if (onLayout)
          motion.measure = (height) => onLayout({ nativeEvent: { layout: { height } } });
        return <div aria-hidden={hidden}>{children}</div>;
      },
    },
    FadeIn: fade,
    FadeOut: fade,
    ReduceMotion: {},
    useAnimatedStyle: () => ({}),
    useSharedValue: (initial: number) =>
      useState(() => {
        let value = initial;
        return {
          get: () => value,
          set: (next: number) => {
            value = next;
          },
        };
      })[0],
    withDelay: (delay: number, animation: number) => {
      motion.delays.push(delay);
      return animation;
    },
    withTiming: (
      value: number,
      config: { duration: number },
      complete?: (done: boolean) => void,
    ) => {
      motion.timings.push(config.duration);
      if (value === 0 && complete) motion.exits.push(() => complete(true));
      return value;
    },
  };
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  motion.announce.mockClear();
  motion.duration = MOBILE_MOTION.enter;
  motion.reduced = false;
  motion.measure = undefined;
  motion.delays.length = motion.timings.length = motion.exits.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("fades only a visible insertion, never first paint, recycling, reorder or search restoration", () => {
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  function Pooled({ ids, visible, enabled }: { ids: string; visible: string; enabled: boolean }) {
    const arrivals = useListArrivals(
      Array.from(ids, (key) => ({ key })),
      enabled,
    );
    return (
      <ListCell arrivals={arrivals} id={visible}>
        {visible}
      </ListCell>
    );
  }
  const render = (ids: string, visible: string, enabled = true) => {
    act(() => root.render(<Pooled ids={ids} visible={visible} enabled={enabled} />));
    vi.advanceTimersByTime(500);
  };
  render("ab", "a");
  render("ab", "b");
  render("cba", "b");
  render("cba", "c");
  render("c", "c", false);
  render("abc", "a");
  expect(motion.timings).toEqual([]);
  render("dabc", "d");
  render("dabc", "a");
  render("dabc", "d");
  expect(motion.timings).toEqual([MOBILE_MOTION.enter]);
});

it("fades an insertion whose cell the list assigns after the commit", () => {
  const root = createRoot(document.createElement("div"));
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  function Late({ ids, visible }: { ids: string; visible: string }) {
    const arrivals = useListArrivals(
      Array.from(ids, (key) => ({ key })),
      true,
    );
    return (
      <ListCell arrivals={arrivals} id={visible}>
        {visible}
      </ListCell>
    );
  }
  act(() => root.render(<Late ids="ab" visible="a" />));
  act(() => root.render(<Late ids="abc" visible="a" />));
  expect(motion.timings).toEqual([]);
  act(() => root.render(<Late ids="abc" visible="c" />));
  expect(motion.timings).toEqual([MOBILE_MOTION.enter]);
});

it("shows what changed while the list was away once it is back", () => {
  const root = createRoot(document.createElement("div"));
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  function Rows({ ids, away }: { ids: string; away: boolean }) {
    const arrivals = useListArrivals(
      Array.from(ids, (key) => ({ key })),
      true,
      { away },
    );
    return Array.from(ids, (key) => (
      <ListCell key={key} arrivals={arrivals} id={key}>
        {key}
      </ListCell>
    ));
  }
  const show = (ids: string, away: boolean) =>
    act(() => root.render(<Rows ids={ids} away={away} />));
  show("ab", false);
  show("ab", true);
  show("cab", true);
  expect(motion.timings).toEqual([]);
  show("cab", false);
  expect(motion.timings).toEqual([MOBILE_MOTION.enter]);
});

it("fades a row that jumps over others and leaves the ones it passes alone", () => {
  const root = createRoot(document.createElement("div"));
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  function Rows({ ids }: { ids: string }) {
    const arrivals = useListArrivals(
      Array.from(ids, (key) => ({ key })),
      true,
    );
    return (
      <>
        {Array.from(ids, (key) => (
          <ListCell key={key} arrivals={arrivals} id={key}>
            {key}
          </ListCell>
        ))}
        <ListDepartures arrivals={arrivals} />
      </>
    );
  }
  const show = (ids: string) => act(() => root.render(<Rows ids={ids} />));
  show("abcd");
  show("dabc");
  expect(motion.timings).toEqual([MOBILE_MOTION.enter]);
  // Rows on both sides, so it waits until they have made room.
  expect(motion.delays).toEqual([160]);
  show("dabce");
  expect(motion.delays).toEqual([160, MOBILE_MOTION.stagger]);
});

it("caps stagger and never delays a reduced-motion insertion", () => {
  const root = createRoot(document.createElement("div"));
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const insert = (index: number) =>
    act(() =>
      root.render(
        <Arrive key={index} index={index}>
          Step
        </Arrive>,
      ),
    );
  insert(0);
  insert(1);
  insert(10);
  motion.reduced = true;
  insert(11);
  expect(motion.delays).toEqual([
    0,
    MOBILE_MOTION.stagger,
    MOBILE_MOTION.stagger * MOBILE_MOTION.staggerLimit,
    0,
  ]);
  expect(motion.timings.at(-1)).toBe(MOBILE_MOTION.adjust);
});

it("keeps a measured wait until the replacement has height, then retires it once", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  act(() =>
    root.render(
      <MotionSwap from="Thinking" value="Reading" waitForLayout>
        {(label) => label}
      </MotionSwap>,
    ),
  );
  act(() => motion.measure?.(0));
  expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe("Thinking");
  expect(motion.timings).toEqual([]);
  act(() => motion.measure?.(42));
  expect(motion.timings).toHaveLength(2);
  act(() => motion.exits[0]?.());
  expect(container.textContent).toBe("Reading");
});

it("keeps one accessible value when a late exit callback races a reversal", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const show = (value: string) =>
    act(() => root.render(<MotionSwap value={value}>{(label) => label}</MotionSwap>));
  show("A");
  expect(motion.timings).toEqual([]);
  show("B");
  show("A");
  act(() => motion.exits[0]?.());
  expect(container.querySelector('[aria-hidden="false"]')?.textContent).toBe("A");
  act(() => motion.exits[1]?.());
  expect(container.textContent).toBe("A");
});

it("lets the words being read fade out though two changes land at once", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const show = (verb: string, object: string) =>
    act(() => root.render(<MotionSwap value={verb}>{(word) => `${word} ${object}`}</MotionSwap>));
  show("Waiting for", "background jobs");
  show("Waited for", "pnpm test");
  show("Waited for,", "pnpm test, done");
  const layers = (hidden: boolean) =>
    [...container.querySelectorAll(`[aria-hidden="${hidden}"]`)].map((node) => node.textContent);
  expect(layers(true)[0]).toBe("Waiting for background jobs");
  expect(layers(false)).toEqual(["Waited for, pnpm test, done"]);
  act(() => motion.exits.forEach((exit) => exit()));
  expect(container.textContent).toBe("Waited for, pnpm test, done");
});

it("keeps short fades in Immediate and system reduced motion", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  function Probe() {
    const { reduced, enter, exit } = useMobileMotion();
    return (
      <span>
        {String(reduced)} {enter} {exit}
      </span>
    );
  }
  for (const [duration, reduced, expected] of [
    [MOBILE_MOTION.enter, false, "false 250 160"],
    [MOBILE_MOTION.exit, false, "false 160 120"],
    [0, false, "true 120 100"],
    [200, true, "true 120 100"],
  ] as const) {
    motion.duration = duration;
    motion.reduced = reduced;
    act(() => root.render(<Probe />));
    expect(container.textContent).toBe(expected);
  }
});

it("reserves a wait slot without handing it off until the preceding text finishes", () => {
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const reveals = new MarkdownReveals();
  const shown = vi.fn();
  act(() =>
    root.render(
      <AfterSend wait onShown={shown} reveals={reveals} runId={null}>
        Thinking
      </AfterSend>,
    ),
  );
  let finish = () => {};
  act(() => {
    vi.advanceTimersByTime(50);
    finish = reveals.begin(null);
  });
  act(() => {
    vi.advanceTimersByTime(500);
  });
  expect(host.textContent).toBe("Thinking");
  expect(shown).not.toHaveBeenCalled();
  act(finish);
  act(() => {
    vi.advanceTimersByTime(MOBILE_MOTION.exit);
  });
  expect(shown).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  "times one receipt from first layout even after a late mount, reduced motion %s",
  (reduced) => {
    vi.useFakeTimers();
    motion.reduced = reduced;
    const host = document.createElement("div");
    const root = createRoot(host);
    using _dispose = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() => root.render(<ReceiptMark label="Received by agent" />));
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(motion.announce).not.toHaveBeenCalled();
    act(() => motion.measure?.(14));
    act(() => {
      vi.advanceTimersByTime(720);
    });
    act(() => motion.measure?.(14));
    act(() => {
      vi.advanceTimersByTime(479);
    });
    expect(host.textContent).toBe("check");
    expect(motion.announce).toHaveBeenCalledExactlyOnceWith("Received by agent");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(host.textContent).toBe("");
  },
);
