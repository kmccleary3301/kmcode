import { requireNativeView } from "expo";
import { useCallback, useRef, type ReactNode, type Ref } from "react";
import { findNodeHandle, type StyleProp, type ViewInstance, type ViewStyle } from "react-native";

import { HoldListEndContext } from "./holdListEndContext";
import type { ListEaseProps } from "./ListEase";

interface NativeListEaseRef {
  readonly holdEnd: (block: number, duration: number) => Promise<void>;
}

const NativeListEase = requireNativeView<{
  readonly ref: Ref<NativeListEaseRef>;
  readonly cue: string | null;
  readonly pinned: boolean;
  readonly style: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}>("T3ListEase");

export function ListEase(props: ListEaseProps) {
  const native = useRef<NativeListEaseRef>(null);
  const holdEnd = useCallback((block: ViewInstance | null, duration: number) => {
    const tag = findNodeHandle(block);
    if (tag != null) void native.current?.holdEnd(tag, duration);
  }, []);
  return (
    <HoldListEndContext value={holdEnd}>
      <NativeListEase ref={native} cue={props.cue} pinned={props.pinned} style={{ flex: 1 }}>
        {props.children}
      </NativeListEase>
    </HoldListEndContext>
  );
}
