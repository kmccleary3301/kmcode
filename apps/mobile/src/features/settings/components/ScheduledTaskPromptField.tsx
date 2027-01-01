import { RowSeparator } from "../../../components/ui/ListRowLayout";
import { T, useGT, useMessages } from "gt-react-native";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import type { ComposerEditorSelection } from "../../../components/ComposerEditor";
import {
  ComposerDictationButton,
  ComposerDictationError,
  ComposerDictationLevelPill,
} from "../../voice-input/ComposerDictationControl";
import type { useVoiceInputController } from "../../voice-input/useVoiceInputController";
import { resolveVoiceComposerPresentation } from "../../voice-input/voiceInputPresentation";

export function ScheduledTaskPromptField(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly selection: ComposerEditorSelection;
  readonly onChangeSelection: (selection: ComposerEditorSelection) => void;
  readonly disabled: boolean;
  readonly voiceInput: ReturnType<typeof useVoiceInputController>;
}) {
  const gt = useGT();
  const m = useMessages();
  const voice = props.voiceInput;
  const presentation = resolveVoiceComposerPresentation(voice.state, m);
  const phase = voice.state.phase;
  const showDictation =
    phase === "recording" || phase === "transcribing" || phase === "post-processing";

  return (
    <View className="gap-2 px-4 py-3">
      <RowSeparator />
      <View className="flex-row items-center gap-2">
        <Text className="shrink text-sm text-foreground-muted">
          <T>Prompt</T>
        </Text>
        {showDictation ? (
          <View className="min-w-0 flex-1 items-end">
            <ComposerDictationLevelPill audioLevels={voice.audioLevels} />
          </View>
        ) : null}
      </View>
      <View className="flex-row items-end">
        <View className="min-w-0 flex-1">
          <TextInput
            accessibilityLabel={gt`Prompt`}
            value={props.value}
            onChangeText={props.onChange}
            selection={props.selection}
            onSelectionChange={({ nativeEvent }) => props.onChangeSelection(nativeEvent.selection)}
            readOnly={props.disabled || voice.freezesEditor}
            multiline
            scrollEnabled
            textAlignVertical="top"
            placeholder={gt`What should the agent do each time?`}
            placeholderTextColorClassName="accent-foreground-muted"
            className="max-h-40 min-h-24 min-w-0 font-sans text-base text-foreground"
          />
        </View>
        <ComposerDictationButton
          state={voice.state}
          statusLabel={presentation.statusLabel}
          isAvailable={voice.isAvailable}
          disabled={props.disabled}
          onStart={voice.start}
          onStop={voice.stop}
          onCancel={voice.cancel}
        />
      </View>
      <ComposerDictationError
        error={phase === "error" ? voice.state.error : null}
        code={voice.state.errorCode}
        onDismiss={voice.cancel}
      />
    </View>
  );
}
