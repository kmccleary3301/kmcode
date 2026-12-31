import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react-native";
import { useEffect, useEffectEvent } from "react";
import { View } from "react-native";

import { AudioTransport } from "../../components/AudioTransport";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { useMediaPreview } from "../../lib/useMediaPreview";
import { useNewSession, useRefreshAssetUrlSuccess } from "../../state/assets";
import { usePlaybackAudioPlayer } from "../voice-input/usePlaybackAudioPlayer";

export function AudioFilePreview(props: {
  uri: string;
  environmentId: EnvironmentId | null;
  onRetry: () => void;
  workspaceResource?: AssetResource | null;
  resolvePlaybackUri?: () => Promise<string | null>;
  /** Follows whether the file can play, as it can also fail later. */
  onLoaded?: (isLoaded: boolean) => void;
}) {
  const gt = useGT();
  const preview = useMediaPreview(props.uri, "audio");
  const refresh = useRefreshAssetUrlSuccess(props.environmentId, props.workspaceResource ?? null);
  const playback = usePlaybackAudioPlayer({
    revisioned: !!props.workspaceResource,
    resolveUri: props.workspaceResource
      ? refresh
      : async () => ({ url: (await props.resolvePlaybackUri?.()) ?? props.uri }),
  });
  const { isLoaded } = playback;
  useNewSession(props.environmentId, () => {
    if (!isLoaded) props.onRetry();
  });
  const handleLoaded = useEffectEvent((loaded: boolean) => props.onLoaded?.(loaded));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the native player's status, which has no event for it
  useEffect(() => handleLoaded(isLoaded), [isLoaded]);
  const duration = playback.duration || preview?.duration || 0;
  return (
    <View className="flex-1 items-center justify-center gap-4 px-4">
      <RaisedSurface className="w-full max-w-[480px] p-2">
        <AudioTransport playback={playback} duration={duration} peaks={preview?.peaks} />
        <View className="flex-row items-center justify-center gap-6">
          <Button
            label="−15s"
            tone="text"
            accessibilityLabel={gt`Back 15 seconds`}
            disabled={!duration || playback.busy || playback.failed}
            onPress={() => playback.seek(Math.max(0, playback.currentTime - 15))}
          />
          <Button
            label="+15s"
            tone="text"
            accessibilityLabel={gt`Forward 15 seconds`}
            disabled={!duration || playback.busy || playback.failed}
            onPress={() => playback.seek(Math.min(duration, playback.currentTime + 15))}
          />
        </View>
      </RaisedSurface>
      {playback.failed ? (
        <Text className="text-center text-foreground">
          <T>This audio could not be played. Try again or save it to open in another app.</T>
        </Text>
      ) : null}
    </View>
  );
}
