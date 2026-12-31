import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeSignature = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      v: Schema.Literal(1),
      id: Schema.String,
      phase: Schema.Literals(["commentary", "final_answer"]),
    }),
  ),
);

// Responses stores the phase inside OMP's opaque text signature. Other models
// can still finish an answer before a todo reminder starts another model call.
export function ompTextPhase(signature: string | undefined, stoppedWithoutTools: boolean) {
  if (signature?.startsWith("{")) {
    const decoded = Option.getOrUndefined(decodeSignature(signature));
    if (decoded) return decoded.phase;
  }
  return stoppedWithoutTools ? "final_answer" : undefined;
}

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
