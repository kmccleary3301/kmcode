import { VideoView } from "expo-video";
import { T, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { useLoadedVideo } from "../lib/useLoadedVideo";
import type { StartedVideoProps } from "./StartedVideo.types";
import { AppActivityIndicator } from "./ui/AppActivityIndicator";
import { AppText } from "./ui/AppText";

/** The player takes the place of its poster. */
export const STARTS_IN_PLACE: boolean = true;

export function StartedVideo(props: StartedVideoProps) {
  const gt = useGT();
  const video = useLoadedVideo(props);
  return (
    <View collapsable={false} style={{ flex: 1 }}>
      <VideoView
        player={video.player}
        style={{ width: "100%", height: "100%" }}
        surfaceType="textureView"
        nativeControls
        contentFit="contain"
        fullscreenOptions={{ enable: true }}
        onFullscreenEnter={video.onFullscreenEnter}
        onFullscreenExit={video.onFullscreenExit}
        allowsPictureInPicture={false}
      />
      {video.failed ? (
        <View className="absolute inset-0 items-center justify-center gap-2 bg-black px-4">
          <AppText className="text-center text-sm text-white/80">
            <T>Video unavailable</T>
          </AppText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Retry video`}
            onPress={video.retry}
            className="min-h-11 justify-center px-4"
          >
            <AppText className="text-sm text-white">
              <T>Retry</T>
            </AppText>
          </Pressable>
        </View>
      ) : video.loading ? (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
          <AppActivityIndicator color="#ffffff" accessibilityLabel={gt`Loading video`} />
        </View>
      ) : null}
    </View>
  );
}
