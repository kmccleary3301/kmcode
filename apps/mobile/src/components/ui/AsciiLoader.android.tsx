import { requireNativeView } from "expo";
import { processColor, type ColorValue, type StyleProp, type ViewStyle } from "react-native";

const NativeAsciiLoader = requireNativeView<{
  readonly color: number;
  readonly style: StyleProp<ViewStyle>;
  readonly testID?: string | undefined;
}>("T3AsciiLoader");

/** The braille spinner for a working agent, drawn as an icon so any `SymbolView` can show it. */
export function AsciiLoader(props: {
  readonly color?: ColorValue | undefined;
  readonly size?: number | undefined;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string | undefined;
}) {
  const color = processColor(props.color);
  const size = props.size ?? 24;
  return (
    <NativeAsciiLoader
      color={typeof color === "number" ? color : 0}
      style={[{ width: size, height: size }, props.style]}
      testID={props.testID}
    />
  );
}
