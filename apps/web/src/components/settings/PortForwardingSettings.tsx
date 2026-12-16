import {
  DEFAULT_PORT_AUTO_FORWARD_LIMIT,
  MAX_PORT_AUTO_FORWARD_LIMIT,
  MIN_PORT_AUTO_FORWARD_LIMIT,
} from "@t3tools/contracts";
import { useState } from "react";
import { useGT } from "gt-react";

import {
  updateClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";
import { isPortForwardingAvailable } from "~/state/portForwarding";
import { Input } from "../ui/input";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function PortForwardingSettings() {
  const limit = useClientSettings((settings) => settings.portAutoForwardLimit);
  const settingsHydrated = useClientSettingsHydrated();
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [draft, setDraft] = useState<string | null>(null);

  if (!isPortForwardingAvailable()) return null;

  const { id, title } = searchableSetting("port-auto-forward-limit");
  return (
    <FoldedSettingsSection
      id={id}
      title={gt`Port forwarding`}
      summary={gt`Up to ${limit} auto-forwarded ports per environment`}
    >
      <SettingsRow
        title={title}
        description={gt`Most ports one environment may auto-forward at once. Auto-forwards close when their server exits, so this only matters when many servers stay up together. Ports you forward yourself don't count.`}
        resetAction={
          limit !== DEFAULT_PORT_AUTO_FORWARD_LIMIT ? (
            <SettingResetButton
              ariaLabel={gt`Reset auto-forward limit`}
              onClick={() =>
                void updateClientSettings({ portAutoForwardLimit: DEFAULT_PORT_AUTO_FORWARD_LIMIT })
              }
            />
          ) : null
        }
        control={
          <Input
            size="sm"
            type="number"
            min={MIN_PORT_AUTO_FORWARD_LIMIT}
            max={MAX_PORT_AUTO_FORWARD_LIMIT}
            className="w-full sm:w-24"
            disabled={!settingsHydrated}
            value={draft ?? String(limit)}
            onChange={(event) => {
              setDraft(event.target.value);
              const parsed = Number(event.target.value);
              if (
                Number.isInteger(parsed) &&
                parsed >= MIN_PORT_AUTO_FORWARD_LIMIT &&
                parsed <= MAX_PORT_AUTO_FORWARD_LIMIT
              ) {
                void updateClientSettings({ portAutoForwardLimit: parsed });
              }
            }}
            onBlur={() => setDraft(null)}
            aria-label={gt`Auto-forward limit`}
          />
        }
      />
    </FoldedSettingsSection>
  );
}
