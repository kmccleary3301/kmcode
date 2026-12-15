export function isOmpNarration(block: unknown): boolean {
  return (
    block !== null &&
    typeof block === "object" &&
    !Array.isArray(block) &&
    "type" in block &&
    block.type === "thinking" &&
    "narration" in block &&
    block.narration === true
  );
}
