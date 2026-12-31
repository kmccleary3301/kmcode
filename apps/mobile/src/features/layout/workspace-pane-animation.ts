import { Platform } from "react-native";
import { useMemo } from "react";
import { useMobileMotion } from "../../components/ui/Motion";
import { MOBILE_EASING } from "../../lib/easing";

// Neighboring panes must finish together or the center column wobbles.
export function useWorkspacePaneTiming() {
  const { reduced, enter } = useMobileMotion();
  return useMemo(
    () => ({
      duration: reduced || Platform.OS === "android" ? 0 : enter,
      easing: MOBILE_EASING.sheet,
    }),
    [enter, reduced],
  );
}
