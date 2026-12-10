import type { EnvironmentId } from "@t3tools/contracts";
import { useEnvironment } from "../../state/environments";
import { AddProviderInstanceDialog } from "../settings/AddProviderInstanceDialog";

/** The provider wizard opened from the model picker, loaded only when requested. */
export function ComposerAddProviderDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const environment = useEnvironment(props.environmentId);
  return (
    <AddProviderInstanceDialog
      open
      environmentId={props.environmentId}
      environmentLabel={environment?.label ?? ""}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    />
  );
}
