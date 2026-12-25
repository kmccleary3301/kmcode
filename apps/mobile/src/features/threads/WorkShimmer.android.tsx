import { requireNativeView } from "expo";
import type { ReactNode } from "react";
import { processColor } from "react-native";

import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { WorkShimmerProps } from "./WorkShimmer.types";

const NativeShimmer = requireNativeView<{
  readonly active: boolean;
  readonly color: number;
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly children: ReactNode;
}>("T3Shimmer");

export function WorkShimmer(props: WorkShimmerProps) {
  const { themeVariables } = useAppearancePreferences();
  const color = processColor(themeVariables["--color-foreground"]);
  return (
    <NativeShimmer
      active={props.active}
      color={typeof color === "number" ? color : 0}
      contentStart={props.contentStart}
      contentEnd={props.contentWidth}
    >
      {props.children(false)}
    </NativeShimmer>
  );
}
