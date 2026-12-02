import { ANOTHER_ADDRESS, type LinkableMachine } from "@t3tools/client-runtime/link-request";

import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export { ANOTHER_ADDRESS };

function MachineName({ machine }: { readonly machine: LinkableMachine }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <EnvironmentMachineIcon kind={machine.machine} className="size-4 shrink-0 opacity-80" />
      <span className="min-w-0 truncate">{machine.label}</span>
    </span>
  );
}

function LinkMachineBadge({ machine }: { readonly machine: LinkableMachine }) {
  if (machine.linked)
    return (
      <Badge variant="success" size="sm">
        Linked
      </Badge>
    );
  if (machine.connected) return null;
  return (
    <Badge variant="outline" size="sm">
      Not connected
    </Badge>
  );
}

export function LinkMachineSelect({
  machines,
  value,
  onChange,
  disabled,
}: {
  readonly machines: ReadonlyArray<LinkableMachine>;
  readonly value: string | null;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
}) {
  const selectedMachine = machines.find((machine) => machine.environmentId === value);
  return (
    <label className="block space-y-1.5">
      <span className="block text-xs font-medium text-foreground">Machine</span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger aria-label="Machine">
          <SelectValue>
            {value === ANOTHER_ADDRESS ? (
              "Another address…"
            ) : selectedMachine ? (
              <MachineName machine={selectedMachine} />
            ) : (
              "Choose a machine"
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {machines.map((machine) => (
            <SelectItem key={machine.environmentId} value={machine.environmentId} hideIndicator>
              <span className="flex min-w-0 items-center justify-between gap-3">
                <MachineName machine={machine} />
                <LinkMachineBadge machine={machine} />
              </span>
            </SelectItem>
          ))}
          <SelectItem value={ANOTHER_ADDRESS} hideIndicator>
            Another address…
          </SelectItem>
        </SelectPopup>
      </Select>
    </label>
  );
}
