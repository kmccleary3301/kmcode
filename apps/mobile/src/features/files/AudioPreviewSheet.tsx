import { ScrollView, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import type { AttachPreviewFile, MediaActionsSource } from "../../lib/mediaActionsSource";
import { useMediaActions } from "../../state/mediaActions";
import { AudioFilePreview } from "./AudioFilePreview";

/** A signed recording should be playable even without an external document viewer. */
export function AudioPreviewSheet(props: {
  readonly uri: string;
  readonly source: MediaActionsSource;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const { source } = props;
  const remote = "resource" in source ? source : null;
  const media = useMediaActions(source, props.onClose, { onAttachFile: props.onAttachFile });
  return (
    <Sheet title="" onClose={props.onClose}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingTop: 24, gap: 24 }}
        >
          <AudioFilePreview
            uri={props.uri}
            environmentId={remote?.environmentId ?? null}
            {...(remote ? { workspaceResource: remote.resource } : {})}
            onRetry={props.onRetry}
          />
          <View className="flex-row flex-wrap items-center justify-center gap-3 pb-6">
            {media.actions.map((action) =>
              action.id === "save" || action.id === "add-to-chat" ? (
                <Button
                  key={action.id}
                  label={action.title}
                  tone="text"
                  disabled={action.disabled ?? false}
                  onPress={action.run}
                />
              ) : null,
            )}
          </View>
        </ScrollView>
      </GestureHandlerRootView>
    </Sheet>
  );
}
