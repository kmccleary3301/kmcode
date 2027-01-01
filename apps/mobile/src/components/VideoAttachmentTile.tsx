import { useGT } from "gt-react-native";
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from "react-native";

import { useIsFocused } from "@react-navigation/native";
import { mediaTime, useMediaPreview } from "../lib/useMediaPreview";
import { cn } from "../lib/cn";
import type { DraftComposerFileAttachment } from "../lib/composerImages";
import { useMediaActions } from "../state/mediaActions";
import { type MediaActionsSource } from "../lib/mediaActionsSource";
import { SymbolView } from "./ui/AppSymbol";
import { AppText } from "./ui/AppText";
import { MediaActionsMenu } from "./MediaActionsMenu";
import { PresentationSource } from "./ui/NativePresentation";
import { VideoThumbnailImage } from "./VideoThumbnailImage";

export function VideoAttachmentTile(props: {
  readonly name: string;
  readonly sourceIdentifier: string;
  readonly thumbnailSource: string | DraftComposerFileAttachment | null;
  readonly actionsSource?: MediaActionsSource;
  readonly compact?: boolean;
  readonly onPress: (sourceIdentifier: string) => void;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const gt = useGT();
  const mediaActions = useMediaActions(props.disabled ? undefined : props.actionsSource);
  const focused = useIsFocused();
  const preview = useMediaPreview(
    focused &&
      props.actionsSource &&
      "resource" in props.actionsSource &&
      typeof props.thumbnailSource === "string"
      ? props.thumbnailSource
      : null,
    "video",
  );
  const hasActions = mediaActions.actions.length > 0;
  return (
    <PresentationSource
      identifier={props.sourceIdentifier}
      accessible={Platform.OS === "ios"}
      accessibilityRole="button"
      accessibilityLabel={gt`Play ${{ name: props.name }}`}
      accessibilityState={{ disabled: props.disabled ?? false }}
      onAccessibilityTap={() => {
        if (!props.disabled) props.onPress(props.sourceIdentifier);
      }}
      accessibilityActions={mediaActions.actions.map(({ id, title }) => ({
        name: id,
        label: title,
      }))}
      onAccessibilityAction={({ nativeEvent }) => {
        if (props.disabled) return;
        mediaActions.actions.find(({ id }) => id === nativeEvent.actionName)?.run();
      }}
    >
      <MediaActionsMenu media={mediaActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Play ${{ name: props.name }}`}
          accessibilityHint={hasActions ? gt`Touch and hold for media actions` : undefined}
          accessibilityState={{ disabled: props.disabled ?? false }}
          disabled={props.disabled}
          onPress={() => props.onPress(props.sourceIdentifier)}
          className={cn("items-center justify-center overflow-hidden bg-black/80", props.className)}
          style={props.style}
        >
          <VideoThumbnailImage
            cacheKey={props.sourceIdentifier}
            source={props.thumbnailSource}
            poster={preview?.poster}
          />
          <View
            className={cn(
              "items-center justify-center rounded-full bg-black/45",
              props.compact ? "size-6" : "size-12",
            )}
          >
            <SymbolView
              name="play.fill"
              size={props.compact ? 15 : 24}
              tintColor="#ffffff"
              type="monochrome"
            />
          </View>
          {!props.compact ? (
            <View className="absolute inset-x-0 bottom-0 flex-row items-center gap-2 bg-black/55 px-2 py-1.5">
              <AppText className="min-w-0 flex-1 text-center text-xs text-white" numberOfLines={1}>
                {props.name}
              </AppText>
              {preview && preview.duration > 0 ? (
                <AppText
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  className="shrink-0 text-xs tabular-nums text-white"
                >
                  {mediaTime(preview.duration)}
                </AppText>
              ) : null}
            </View>
          ) : null}
        </Pressable>
      </MediaActionsMenu>
    </PresentationSource>
  );
}
