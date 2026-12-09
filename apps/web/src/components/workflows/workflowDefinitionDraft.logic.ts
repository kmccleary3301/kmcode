export type WorkflowDefinitionDiskChange = "unchanged" | "follow" | "conflict";

export function workflowDefinitionDiskChange(input: {
  readonly baseline: string;
  readonly edited: string;
  readonly disk: string;
}): WorkflowDefinitionDiskChange {
  if (input.disk === input.baseline) return "unchanged";
  return input.edited === input.baseline ? "follow" : "conflict";
}

export function isSaveChord(
  event: {
    readonly key: string;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly shiftKey: boolean;
  },
  mac: boolean,
): boolean {
  if (event.key.toLowerCase() !== "s" || event.altKey || event.shiftKey) return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}
