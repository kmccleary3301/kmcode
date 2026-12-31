import { useGT } from "gt-react-native";
import { Platform, View } from "react-native";

import { IPAD_HOME_TITLE_OFFSET } from "../lib/layoutMetrics";
import { NATIVE_WORKSPACE_COLUMNS_SUPPORTED } from "../native/NativeWorkspaceColumns";
import { BrandMark } from "./BrandMark";
import { useAndroidControlSizing } from "./ui/useAndroidControlSizing";

export function brandTitleOffset(): number {
  if (Platform.OS !== "ios") return 0;
  return Platform.isPad && !NATIVE_WORKSPACE_COLUMNS_SUPPORTED ? IPAD_HOME_TITLE_OFFSET : 0;
}

export function CompactBrandTitle(
  props: {
    readonly allowFontScaling?: boolean;
    readonly accessibilityLabel?: string;
    readonly fit?: boolean;
  } = {},
) {
  const gt = useGT();
  const { scale } = useAndroidControlSizing();
  return (
    <View
      aria-level={1}
      accessibilityLabel={props.accessibilityLabel ?? gt`KM Code, Threads`}
      accessible
      role="heading"
      className="min-w-0 flex-row items-center"
      style={{ marginLeft: brandTitleOffset(), flex: props.fit ? 1 : undefined }}
    >
      <BrandMark headerScale={scale} allowFontScaling={props.allowFontScaling ?? true} />
    </View>
  );
}
