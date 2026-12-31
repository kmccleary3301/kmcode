import { StyleSheet, View, type ViewProps } from "react-native";

import { cn } from "../../lib/cn";
import { useControlTheme } from "./useControlTheme";

/**
 * A card that sits above the page. A soft shadow and a hairline separate it, so it needs no outline.
 * Give nested shapes a radius of this one minus the padding between them.
 */
export function RaisedSurface({
  className,
  style,
  floating = false,
  ...props
}: ViewProps & {
  /** Over scrolling content: a deeper shadow keeps the edge readable. */
  readonly floating?: boolean;
}) {
  const { colors } = useControlTheme();
  const shadow = colors["--color-raised-shadow"];
  return (
    <View
      {...props}
      className={cn("rounded-[20px] border-raised-border bg-raised", className)}
      style={[
        {
          borderWidth: StyleSheet.hairlineWidth,
          boxShadow: floating
            ? `0 2px 6px ${shadow}, 0 10px 28px ${shadow}`
            : `0 1px 2px ${shadow}, 0 4px 14px ${shadow}`,
        },
        style,
      ]}
    />
  );
}
