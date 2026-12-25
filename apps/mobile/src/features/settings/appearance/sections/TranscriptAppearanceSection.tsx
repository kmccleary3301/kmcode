import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../../components/ui/AppText";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { PressScale } from "../../../../components/ui/PressScale";
import type { TranscriptStyle } from "../../../../lib/transcriptStyle";
import { useReduceMotionEnabled } from "../../../../lib/appState";
import { SettingsSection } from "../../components/SettingsSection";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";
import { ConversationAppearancePreview } from "../components/AppearancePreviews";

const STYLES: ReadonlyArray<{ readonly id: TranscriptStyle; readonly label: string | Msg }> = [
  { id: "minimal", label: msg({ context: "transcript style name" })`Minimal` },
  { id: "minimal-plus", label: msg({ context: "transcript style name" })`Minimal+` },
  { id: "km", label: msg({ context: "transcript style name" })`KM` },
  { id: "terminal", label: msg({ context: "transcript style name" })`Terminal` },
];

export function TranscriptAppearanceSection() {
  const gt = useGT();
  const m = useMessages();
  const reduced = useReduceMotionEnabled();
  const { isReady, transcriptStyle, setTranscriptStyle, appearance, messageFontFamily, motion } =
    useAppearancePreferences();
  const [replayKey, setReplayKey] = useState(0);
  const manual = reduced || motion === "immediate";

  return (
    <SettingsSection>
      <ConversationAppearancePreview
        fontSize={appearance.baseFontSize}
        messageFontFamily={messageFontFamily}
        replayKey={replayKey}
        transcriptStyle={transcriptStyle}
      />
      <View className="px-4 pb-3">
        <PressScale
          accessibilityRole="button"
          className="self-start"
          contentClassName="min-h-12 justify-center rounded-full bg-subtle px-5"
          disabled={!isReady}
          onPress={() => setReplayKey((key) => key + 1)}
        >
          <Text className="text-foreground">
            {manual && replayKey % 4 !== 0 ? gt`Next` : gt`Replay preview`}
          </Text>
        </PressScale>
      </View>
      <View className="h-hairline bg-separator" />
      {STYLES.map((style, index) => (
        <ListChoiceRow
          key={style.id}
          label={m(style.label)}
          selected={style.id === transcriptStyle}
          separated={index > 0}
          disabled={!isReady}
          onPress={() => {
            setReplayKey(0);
            setTranscriptStyle(style.id);
          }}
        />
      ))}
    </SettingsSection>
  );
}
