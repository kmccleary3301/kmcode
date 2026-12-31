import { View } from "react-native";

import type { useMediaActions } from "../state/mediaActions";
import { AppActivityIndicator } from "./ui/AppActivityIndicator";
import { MotionSwap } from "./ui/Motion";
import { PressScale } from "./ui/PressScale";
import { SymbolView } from "./ui/AppSymbol";
import { AppText } from "./ui/AppText";
import { MediaActionsMenu } from "./MediaActionsMenu";
import { MediaSourceCaption } from "./MediaSourceCaption";

/** Saving is one tap away; without a library to save to, sharing is. */
function SaveButton({ media }: { readonly media: ReturnType<typeof useMediaActions> }) {
  const library = media.actions.find(({ id }) => id === "save-to-library");
  const action = library ?? media.actions.find(({ id }) => id === "save");
  if (!action) return null;
  const busy = library ? media.saving : media.sharing;
  const icon = !library ? "square.and.arrow.up" : media.saved ? "checkmark" : "tray.and.arrow.down";
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={action.title}
      accessibilityState={{ disabled: Boolean(action.disabled), busy }}
      disabled={action.disabled}
      onPress={action.run}
      contentClassName="size-12 items-center justify-center"
    >
      <MotionSwap icon value={busy ? "busy" : icon} className="size-6 items-center justify-center">
        {(shown) =>
          shown === "busy" ? (
            <AppActivityIndicator color="#ffffff" />
          ) : (
            <SymbolView name={shown} size={22} tintColor="#ffffff" type="monochrome" />
          )
        }
      </MotionSwap>
    </PressScale>
  );
}

/** The bar over a full-screen image or video: always dark, whatever the app theme. */
export function MediaPreviewHeader(props: {
  readonly title: string;
  readonly lastTitle?: string | undefined;
  readonly media: ReturnType<typeof useMediaActions>;
  readonly showsSave?: boolean;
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
        {props.showsSave ? <SaveButton media={props.media} /> : null}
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
