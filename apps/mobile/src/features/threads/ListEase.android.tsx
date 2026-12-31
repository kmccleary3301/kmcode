import { requireNativeView } from "expo";
import { useCallback, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import {
  findNodeHandle,
  processColor,
  type StyleProp,
  type ViewInstance,
  type ViewStyle,
} from "react-native";

import type { LaunchSend, LeaveForEnd } from "./send-presentation";
import { HoldListEndContext } from "./holdListEndContext";
import type { ListEaseProps } from "./ListEase";

interface NativeListEaseRef {
  readonly launchSend: LaunchSend;
  readonly leaveForEnd: LeaveForEnd;
  readonly holdEnd: (block: number, duration: number) => Promise<void>;
}

const NativeListEase = requireNativeView<{
  readonly ref: Ref<NativeListEaseRef>;
  readonly barColor: number;
  readonly pageColor: number;
  readonly cue: string | null;
  readonly topInset: number;
  readonly placedScale: number;
  readonly openingInset: number;
  readonly openingOffset: number;
  readonly replacements: number;
  readonly jumping: boolean;
  readonly feedEdge: number;
  readonly reservingReply: boolean;
  readonly pinned: boolean;
  readonly following: boolean;
  readonly style: StyleProp<ViewStyle>;
  readonly children: ReactNode;
}>("T3ListEase");

export function ListEase(props: ListEaseProps) {
  const color = processColor(props.barColor);
  const page = processColor(props.pageColor);
  const native = useRef<NativeListEaseRef>(null);
  useImperativeHandle(
    props.launchSend,
    (): LaunchSend =>
      (...args) =>
        native.current?.launchSend(...args) ?? Promise.resolve(false),
    [],
  );
  useImperativeHandle(
    props.leaveForEnd,
    (): LeaveForEnd => (composer) =>
      native.current?.leaveForEnd(composer) ?? Promise.resolve(false),
    [],
  );
  const holdEnd = useCallback((block: ViewInstance | null, duration: number) => {
    const tag = findNodeHandle(block);
    if (tag != null) void native.current?.holdEnd(tag, duration);
  }, []);
  return (
    <HoldListEndContext value={holdEnd}>
      <NativeListEase
        ref={native}
        barColor={typeof color === "number" ? color : 0}
        pageColor={typeof page === "number" ? page : 0}
        cue={props.cue}
        topInset={props.topInset}
        placedScale={props.placedScale}
        openingInset={props.openingInset}
        openingOffset={props.openingOffset}
        replacements={props.replacements}
        jumping={props.jumping}
        feedEdge={props.feedEdge}
        reservingReply={props.reservingReply}
        pinned={props.pinned}
        following={props.following}
        style={{ flex: 1 }}
      >
        {props.children}
      </NativeListEase>
    </HoldListEndContext>
  );
}
