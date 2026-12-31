import { type StyleProp, View, type ViewStyle } from "react-native";

import { themeColorWithAlpha } from "../../lib/mobileTheme";

/** Content fading into the surface behind it at a scroll or clip edge. `color` must be opaque. */
export function EdgeFade(props: {
  /** The side where `color` is solid. */
  readonly edge: "top" | "bottom";
  readonly color: string;
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      pointerEvents="none"
      className={props.className}
      style={[
        props.style,
        {
          experimental_backgroundImage: `linear-gradient(to ${props.edge}, ${themeColorWithAlpha(props.color, 0)}, ${props.color})`,
        },
      ]}
    />
  );
}
