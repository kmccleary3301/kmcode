import { requireNativeView } from "expo";
import { processColor, type ColorValue, type StyleProp, type ViewStyle } from "react-native";

const NativeMonitoringEye = requireNativeView<{
  readonly color: number;
  readonly style: StyleProp<ViewStyle>;
  readonly testID?: string | undefined;
}>("T3MonitoringEye");

/** The eye for a thread whose background work is being watched. It glances around now and then. */
export function MonitoringEye(props: {
  readonly color?: ColorValue | undefined;
  readonly size?: number | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string | undefined;
}) {
  const color = processColor(props.color);
  const size = props.size ?? 24;
  return (
    <NativeMonitoringEye
      color={typeof color === "number" ? color : 0}
      style={[{ width: size, height: size }, props.style]}
      testID={props.testID}
    />
  );
}
