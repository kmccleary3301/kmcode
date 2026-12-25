import { Image } from "expo-image";
import { View } from "react-native";

import { AppText as Text } from "./ui/AppText";

export function BrandMark(props: {
  readonly headerScale?: number;
  readonly allowFontScaling?: boolean;
}) {
  const scale = props.headerScale ?? 1;
  const size = props.headerScale === undefined ? 32 : Math.round(24 * scale);
  return (
    <View className="min-w-0 shrink flex-row items-center" style={{ gap: 8 * scale }}>
      <Image
        source={require("../../assets/kmcode-cloud-nightly.png")}
        accessibilityIgnoresInvertColors
        style={{ width: size, height: size, borderRadius: size * 0.29 }}
      />
      <Text
        allowFontScaling={props.allowFontScaling}
        maxFontSizeMultiplier={1.4}
        numberOfLines={1}
        className="shrink font-t3-bold text-foreground"
        style={{ fontSize: 20 * scale, letterSpacing: -0.5 * scale }}
      >
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- KM Code is the product name. */}
        KM Code
      </Text>
    </View>
  );
}
