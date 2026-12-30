import { Platform, TurboModuleRegistry, type TurboModule } from "react-native";

interface ScreensModule extends TurboModule {
  setPageMotion?: (
    event: "instant" | "smooth" | "keyboard" | "pointer" | "hold" | "free" | `length:${number}`,
  ) => boolean;
}

export const screensModule =
  Platform.OS === "android" ? TurboModuleRegistry.get<ScreensModule>("RNSModule") : null;
