import { StyleSheet, View } from "react-native";

import { MOBILE_SHAPE } from "../../lib/designTokens";
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";

/** The lit top edge of a dark sheet. Its surface matches the page, so dimming alone hides where it starts. */
export function SheetEdge() {
  const { themeAppearance } = useAppearancePreferences();
  if (themeAppearance !== "dark") return null;
  return <View collapsable={false} pointerEvents="none" style={styles.edge} />;
}

const styles = StyleSheet.create({
  edge: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: MOBILE_SHAPE.sheet,
    borderColor: "rgba(255, 255, 255, 0.16)",
    borderTopWidth: 1,
    borderTopLeftRadius: MOBILE_SHAPE.sheet,
    borderTopRightRadius: MOBILE_SHAPE.sheet,
  },
});
