import {
  AuthSettingsWriteScope,
  ENVIRONMENT_NAME_MAX_LENGTH,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import { useRef, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export interface RenameEnvironmentTarget {
  readonly environmentId: EnvironmentId;
  /** The name the server reports, which every device shows. */
  readonly label: string;
  /** Null while this device is not connected to the environment. */
  readonly serverConfig: Pick<ServerConfig, "environment"> | null;
}

// The popup unmounts when closed, so each open starts from the current name.
function RenameEnvironmentForm({
  target,
  onSaveStart,
}: {
  readonly target: RenameEnvironmentTarget;
  readonly onSaveStart: () => () => void;
}) {
  const { environmentId, serverConfig } = target;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const blocked =
    serverConfig === null
      ? "Connect to this environment to rename it."
      : serverConfig.environment.capabilities.environmentName !== true
        ? "Update KM Code on this environment to rename it."
        : !canWriteSettings
          ? "Your session on this environment cannot change its settings."
          : null;
  // Follows the live name until edited, so a rename from another device is not undone here.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? target.label;
  const [saving, setSaving] = useState(false);
  const persistServerSettings = useAtomCommand(
    serverEnvironment.updateSettings,
    "server settings update",
  );
  const trimmed = name.trim();
  const canSave =
    !saving &&
    blocked === null &&
    trimmed !== target.label &&
    trimmed.length <= ENVIRONMENT_NAME_MAX_LENGTH;

  const save = async () => {
    if (!canSave) return;
    const onDone = onSaveStart();
    setSaving(true);
    // An empty name gives the environment its machine's name. A failure shows its own toast.
    const result = await persistServerSettings({
      environmentId,
      input: { patch: { environmentName: trimmed } },
    });
    setSaving(false);
    if (result._tag === "Success") onDone();
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>Rename environment</DialogTitle>
        <DialogDescription>
          Changes how this environment is named on every device connected to it. Leave it blank to
          use the machine name.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-1.5">
          <Label htmlFor="environment-label">Name</Label>
          <Input
            id="environment-label"
            value={name}
            onChange={(event) =>
              setDraft(event.target.value === target.label ? null : event.target.value)
            }
            placeholder="Machine name"
            maxLength={ENVIRONMENT_NAME_MAX_LENGTH}
            disabled={saving || blocked !== null}
            autoFocus
          />
          {blocked !== null ? <p className="text-sm text-muted-foreground">{blocked}</p> : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
          Cancel
        </DialogClose>
        <Button type="submit" disabled={!canSave}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Renames an environment on its server, so every device shows the new name. */
export function RenameEnvironmentDialog({
  open,
  onOpenChange,
  target,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: RenameEnvironmentTarget;
}) {
  const openingRef = useRef(0);
  const handleOpenChange = (nextOpen: boolean) => {
    openingRef.current += 1;
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <RenameEnvironmentForm
          target={target}
          onSaveStart={() => {
            const opening = openingRef.current;
            return () => {
              if (openingRef.current === opening) {
                onOpenChange(false);
              }
            };
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}
