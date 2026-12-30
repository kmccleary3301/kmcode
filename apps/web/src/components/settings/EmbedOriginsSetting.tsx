import { AuthAccessWriteScope, EMBED_ORIGINS_MAX_COUNT, isEmbedOrigin } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingResetButton } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function EmbedOriginsSetting() {
  const gt = useGT();
  const saved = useScopedSettings((settings) => settings.embedOrigins).join("\n");
  const { targets } = useSettingsScope();
  const mixed = useScopedSettingsMixed(["embedOrigins"]);
  const canWriteSettings = useScopedSettingsWriteAllowed(AuthAccessWriteScope);
  const updateSettings = useUpdateScopedSettings();
  const edited = useRef(false);
  const [rejected, setRejected] = useState<{ draftKey: string; message: string } | null>(null);
  const draftKey = `${targets.map((target) => target.environmentId).join(",")}:${mixed}:${saved}`;
  const error = rejected?.draftKey === draftKey ? rejected.message : null;

  const commit = (draft: string) => {
    if (!edited.current) return;
    const origins = [...new Set(draft.split(/[\s,]+/).filter((entry) => entry !== ""))];
    const invalid = origins.find((origin) => !isEmbedOrigin(origin));
    if (invalid !== undefined) {
      const message = gt`${{ address: invalid }} is not an exact address. Use one like https://aperture.example.com, with no path or wildcard. http:// works only for localhost and 127.0.0.1.`;
      setRejected({ draftKey, message });
      return;
    }
    if (origins.length > EMBED_ORIGINS_MAX_COUNT) {
      const message = gt`Enter at most ${{ max: EMBED_ORIGINS_MAX_COUNT }} addresses.`;
      setRejected({ draftKey, message });
      return;
    }
    edited.current = false;
    if (mixed || origins.join("\n") !== saved) updateSettings({ embedOrigins: origins });
  };

  return (
    <SettingsRow
      serverScoped
      settingKeys={["embedOrigins"]}
      title={gt`Pages that may show KM Code`}
      description={gt`Web addresses that may show KM Code inside them, one per line. People using those pages can act in KM Code, including approving what agents ask to do. Reload the page after a change.`}
      status={
        error === null ? undefined : (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )
      }
      resetAction={
        mixed || saved !== "" ? (
          <SettingResetButton
            ariaLabel={gt`Clear pages that may show KM Code`}
            disabled={!canWriteSettings}
            onClick={() => updateSettings({ embedOrigins: [] })}
          />
        ) : null
      }
    >
      <div className="mt-3 max-w-2xl pb-3.5">
        <Textarea
          key={draftKey}
          aria-label={gt`Pages that may show KM Code`}
          aria-invalid={error !== null}
          autoCapitalize="none"
          spellCheck={false}
          disabled={!canWriteSettings}
          rows={2}
          defaultValue={mixed ? "" : saved}
          placeholder={
            mixed
              ? gt`Mixed. Enter addresses to apply to all selected targets.`
              : "https://aperture.example.com"
          }
          onChange={() => {
            edited.current = true;
            setRejected(null);
          }}
          onBlur={(event) => commit(event.target.value)}
        />
      </div>
    </SettingsRow>
  );
}
