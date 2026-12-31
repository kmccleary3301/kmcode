import { DEFAULT_UNIFIED_SETTINGS, ThinkingIconStyle } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";
import { THINKING_ICONS } from "../chat/activityIcons";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function ThinkingIconRow() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const { thinkingIcon } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("thinking-icon")}
      description={gt`The mark beside an agent's thinking.`}
      resetAction={
        thinkingIcon === DEFAULT_UNIFIED_SETTINGS.thinkingIcon ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset thinking icon to default`}
            onClick={() => updateSettings({ thinkingIcon: DEFAULT_UNIFIED_SETTINGS.thinkingIcon })}
          />
        )
      }
      control={
        <ToggleGroup
          aria-label={gt`Thinking icon`}
          value={[thinkingIcon]}
          onValueChange={([next]) => {
            const style = ThinkingIconStyle.literals.find((literal) => literal === next);
            if (style) updateSettings({ thinkingIcon: style });
          }}
        >
          {ThinkingIconStyle.literals.map((style) => {
            const { Icon, label } = THINKING_ICONS[style];
            return (
              <Tooltip key={style}>
                <TooltipTrigger
                  render={
                    <ToggleGroupItem value={style} aria-label={m(label)}>
                      <Icon className="size-4" aria-hidden />
                    </ToggleGroupItem>
                  }
                />
                <TooltipPopup side="top">{m(label)}</TooltipPopup>
              </Tooltip>
            );
          })}
        </ToggleGroup>
      }
    />
  );
}
