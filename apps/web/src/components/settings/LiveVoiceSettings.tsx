import { useGT } from "gt-react";
import { useLiveVoicePreferences } from "~/speech/liveVoicePreferences";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const voices = [
  "Arbor",
  "Vale",
  "Juniper",
  "Bubbie",
  "Breeze",
  "Spruce",
  "Maple",
  "Ember",
  "Cove",
  "Sol",
  "Aube",
  "Rivage",
  "Miko",
  "Sonna",
  "Leher",
  "Neer",
  "Himari",
  "Rindō",
  "Hanul",
  "Haetsal",
  "Viola",
  "Rio",
  "Tonada",
  "Faro",
  "Tinta",
  "Arrullo",
];

export function LiveVoiceSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const [preferences, save] = useLiveVoicePreferences();
  const engines = { auto: gt`Automatic`, custom: gt`Custom voice`, off: gt`Off` };
  return (
    <SettingsSection id="voice-conversation" title={gt`Conversation`}>
      <SettingsRow
        {...setting("live-voice")}
        devicePreference
        description={gt`Automatic uses the voice service configured in the active OMP session. Calls can start work and use your provider’s allowance. Dictation only edits your draft.`}
        control={
          <Select
            value={preferences.engine}
            onValueChange={(engine) => {
              if (engine) save({ ...preferences, engine, quickStart: false });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Live voice`}>
              <SelectValue>{engines[preferences.engine]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {(["auto", "custom", "off"] as const).map((id) => (
                <SelectItem key={id} value={id}>
                  {engines[id]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      {preferences.engine !== "off" && (
        <>
          {preferences.engine === "custom" && (
            <SettingsRow
              devicePreference
              title={gt`Speaking voice`}
              description={gt`Choose a Codex voice or keep the one set in OMP. Availability depends on your account.`}
              control={
                <Select
                  value={preferences.voice}
                  onValueChange={(voice) => {
                    if (voice !== null) save({ ...preferences, voice });
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Speaking voice`}>
                    <SelectValue>{preferences.voice || gt`Account default`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="">{gt`Account default`}</SelectItem>
                    {voices.map((voice) => (
                      <SelectItem key={voice} value={voice}>
                        {voice}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />
          )}
          <SettingsRow
            devicePreference
            title={gt`Double-tap for Live`}
            description={gt`Double-tap the waveform beside the mic to start a call without confirmation.`}
            control={
              <Switch
                aria-label={gt`Double-tap for Live`}
                checked={preferences.quickStart}
                onCheckedChange={(quickStart) => save({ ...preferences, quickStart })}
              />
            }
          />
        </>
      )}
    </SettingsSection>
  );
}
