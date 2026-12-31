import { useGT, useMessages } from "gt-react-native";

import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { THINKING_ICONS } from "@t3tools/client-runtime/activityIcons";
import { ThinkingIcon } from "../../../threads/AgentStepIcon";
import { SettingsSection } from "../../components/SettingsSection";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";

export function ThinkingIconSection() {
  const gt = useGT();
  const m = useMessages();
  const { isReady, thinkingIcon, setThinkingIcon } = useAppearancePreferences();
  return (
    <SettingsSection title={gt`Thinking icon`} separated>
      {THINKING_ICONS.map(({ id, label }, index) => (
        <ListChoiceRow
          key={id}
          label={m(label)}
          leading={<ThinkingIcon style={id} size={22} colorClassName="accent-foreground" />}
          selected={id === thinkingIcon}
          separated={index > 0}
          disabled={!isReady}
          onPress={() => setThinkingIcon(id)}
        />
      ))}
    </SettingsSection>
  );
}
