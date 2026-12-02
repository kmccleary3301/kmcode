export type WorkflowDefinitionDiskChange = "unchanged" | "follow" | "conflict";

export function workflowDefinitionDiskChange(input: {
  readonly baseline: string;
  readonly edited: string;
  readonly disk: string;
}): WorkflowDefinitionDiskChange {
  if (input.disk === input.baseline) return "unchanged";
  return input.edited === input.baseline ? "follow" : "conflict";
}
