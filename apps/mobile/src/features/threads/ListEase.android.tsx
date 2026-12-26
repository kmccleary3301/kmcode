import { requireNativeView } from "expo";
import { useCallback, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import { findNodeHandle, type StyleProp, type ViewInstance, type ViewStyle } from "react-native";

import { MOBILE_MOTION } from "../../lib/designTokens";
import { HoldListEndContext } from "./holdListEndContext";
import type { ListEaseProps } from "./ListEase";

interface NativeListEaseRef {
  readonly crossToEnd: (
    inset: number,
    leave: number,
    enter: number,
    travel: number,
  ) => Promise<boolean>;
  readonly holdEnd: (block: number, duration: number) => Promise<void>;
}

const NativeListEase = requireNativeView<{
  readonly ref: Ref<NativeListEaseRef>;
  readonly cue: string | null;
  readonly pinned: boolean;
  readonly following: boolean;
  readonly style: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}>("T3ListEase");

export function ListEase(props: ListEaseProps) {
  const native = useRef<NativeListEaseRef>(null);
  useImperativeHandle(
    props.crossToEnd,
    () => async () =>
      native.current?.crossToEnd(
        props.topInset,
        MOBILE_MOTION.enter - MOBILE_MOTION.exit,
        MOBILE_MOTION.exit,
        MOBILE_MOTION.travel,
      ) ?? false,
    [props.topInset],
  );
  const holdEnd = useCallback((block: ViewInstance | null, duration: number) => {
    const tag = findNodeHandle(block);
    if (tag != null) void native.current?.holdEnd(tag, duration);
  }, []);
  return (
    <HoldListEndContext value={holdEnd}>
      <NativeListEase
        ref={native}
        cue={props.cue}
        pinned={props.pinned}
        following={props.following}
        style={{ flex: 1 }}
      >
        {props.children}
      </NativeListEase>
    </HoldListEndContext>
  );
}
