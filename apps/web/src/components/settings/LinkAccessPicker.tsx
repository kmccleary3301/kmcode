import type { AuthMcpClientAccess } from "@t3tools/contracts";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const ACCESS_CHOICES: ReadonlyArray<{
  readonly access: AuthMcpClientAccess;
  readonly label: string;
  readonly description: string;
}> = [
  {
    access: "read-only",
    label: "Read only",
    description: "Read projects and threads; cannot start or change work.",
  },
  {
    access: "approval-required",
    label: "Supervised",
    description: "Ask before commands and file changes.",
  },
  {
    access: "auto-accept-edits",
    label: "Auto-accept edits",
    description: "Auto-approve edits, ask before other actions.",
  },
  {
    access: "auto",
    label: "Auto",
    description: "Supported providers approve routine actions; others still ask.",
  },
  {
    access: "full-access",
    label: "Full access",
    description: "Allow commands and edits without prompts.",
  },
];

export function LinkAccessPicker(props: {
  readonly value: AuthMcpClientAccess;
  readonly onChange: (value: AuthMcpClientAccess) => void;
  readonly disabled?: boolean;
  /** Handoff needs a write-capable link to create the destination project and continue. */
  readonly forWriting?: boolean;
}) {
  const choices = ACCESS_CHOICES.filter(
    (choice) => !props.forWriting || choice.access !== "read-only",
  );
  const selected = choices.find((choice) => choice.access === props.value) ?? choices[0];
  return (
    <label className="block space-y-1.5">
      <span className="block text-xs font-medium text-foreground">Access for agents here</span>
      <Select
        value={selected?.access ?? null}
        disabled={props.disabled}
        onValueChange={(value) => {
          const choice = choices.find((candidate) => candidate.access === value);
          if (choice) props.onChange(choice.access);
        }}
      >
        <SelectTrigger size="sm" aria-label="Access for agents here">
          <SelectValue>{selected?.label ?? null}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {choices.map((choice) => (
            <SelectItem key={choice.access} value={choice.access}>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span>{choice.label}</span>
                <span className="text-xs text-muted-foreground">{choice.description}</span>
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </label>
  );
}
