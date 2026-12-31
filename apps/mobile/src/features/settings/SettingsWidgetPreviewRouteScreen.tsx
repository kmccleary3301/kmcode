import { useGT } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { ContentAppearanceSection } from "./appearance/sections/ContentAppearanceSection";
import { SettingsScreen } from "./components/SettingsScreen";

export function SettingsWidgetPreviewRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={gt`Widget preview`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <ContentAppearanceSection />
      </ScreenScrollView>
    </SettingsScreen>
  );
}
