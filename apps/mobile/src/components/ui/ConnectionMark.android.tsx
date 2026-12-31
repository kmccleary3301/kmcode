import { requireNativeView } from "expo";
import { processColor, type ColorValue, type StyleProp, type ViewStyle } from "react-native";

type MarkKind = "connecting" | "syncing" | "clock" | "starting";

const NativeConnectionMark = requireNativeView<{
  readonly color: number;
  readonly kind: MarkKind;
  readonly style: StyleProp<ViewStyle>;
  readonly testID?: string | undefined;
}>("T3ConnectionMark");

interface ConnectionMarkProps {
  readonly color?: ColorValue | undefined;
  readonly size?: number | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string | undefined;
}

function ConnectionMark(props: ConnectionMarkProps & { readonly kind: MarkKind }) {
  const color = processColor(props.color);
  const size = props.size ?? 24;
  return (
    <NativeConnectionMark
      color={typeof color === "number" ? color : 0}
      kind={props.kind}
      style={[{ width: size, height: size }, props.style]}
      testID={props.testID}
    />
  );
}

/** Wi-Fi arcs that light up from the inside out while a connection is being made. */
export function ConnectingMark(props: ConnectionMarkProps) {
  return <ConnectionMark {...props} kind="connecting" />;
}

/** Two arrows that turn while messages or threads catch up. */
export function SyncingMark(props: ConnectionMarkProps) {
  return <ConnectionMark {...props} kind="syncing" />;
}

/** A clock whose hand turns while a message is on its way. */
export function WaitClockMark(props: ConnectionMarkProps) {
  return <ConnectionMark {...props} kind="clock" />;
}

/** A ring that turns around the logo of an agent that is starting. */
export function StartingRing(props: ConnectionMarkProps) {
  return <ConnectionMark {...props} kind="starting" />;
}
