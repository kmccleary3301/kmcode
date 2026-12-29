import { View } from "react-native";

import type { useMediaActions } from "../state/mediaActions";
import { MotionSwap } from "./ui/Motion";
import { PressScale } from "./ui/PressScale";
import { SymbolView } from "./ui/AppSymbol";
import { AppText } from "./ui/AppText";
import { MediaActionsMenu } from "./MediaActionsMenu";
import { MediaSourceCaption } from "./MediaSourceCaption";

/** The bar over a full-screen image or video: always dark, whatever the app theme. */
export function MediaPreviewHeader(props: {
  readonly title: string;
  readonly lastTitle?: string | undefined;
  readonly media: ReturnType<typeof useMediaActions>;
  readonly closeAccessibilityLabel: string;
  readonly onClose: () => void;
}) {
  return (
    <>
      <View className="min-h-14 flex-row items-center gap-3 pl-4 pr-2">
        <MotionSwap value={props.title} from={props.lastTitle} className="flex-1 justify-center">
          {(title) => (
            <AppText className="font-t3-medium text-base text-white" numberOfLines={2}>
              {title}
            </AppText>
          )}
        </MotionSwap>
        <MediaActionsMenu media={props.media} inModal />
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={props.closeAccessibilityLabel}
          onPress={props.onClose}
          className="size-12 items-center justify-center rounded-full bg-white/10"
          contentClassName="size-12 items-center justify-center"
        >
          <SymbolView name="xmark" size={20} tintColor="#ffffff" type="monochrome" />
        </PressScale>
      </View>
      <MediaSourceCaption source={props.media.title} />
    </>
  );
}
