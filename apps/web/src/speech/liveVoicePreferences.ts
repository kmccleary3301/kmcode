import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";

const LiveVoiceSettings = Schema.Struct({
  engine: Schema.Literals(["auto", "custom", "off"]),
  voice: Schema.String.check(Schema.isMaxLength(64)),
  quickStart: Schema.Boolean,
});
const defaults: typeof LiveVoiceSettings.Type = { engine: "auto", voice: "", quickStart: false };

export function useLiveVoicePreferences() {
  return useLocalStorage("t3code:voice-conversation:v1", defaults, LiveVoiceSettings);
}
