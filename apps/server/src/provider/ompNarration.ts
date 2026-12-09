/** OMP tags user-facing narration on a thinking block; unmarked thinking stays reasoning. */
export function isOmpNarration(block: unknown): boolean {
  return (
    typeof block === "object" &&
    block !== null &&
    "type" in block &&
    block.type === "thinking" &&
    "narration" in block &&
    block.narration === true
  );
}
