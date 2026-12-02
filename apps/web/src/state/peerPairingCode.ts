import { createPeerPairingCodeCommand } from "@t3tools/client-runtime/state/peer-pairing-code";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AuthMcpClientAccess, EnvironmentId } from "@t3tools/contracts";
import * as Result from "effect/Result";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const mintPeerPairingCode = createPeerPairingCodeCommand(connectionAtomRuntime);

/** Mints a one-use pairing code on a connected environment without logging it. */
export async function mintPairingCodeOn(
  environmentId: EnvironmentId,
  access: AuthMcpClientAccess,
): Promise<Result.Result<string, unknown>> {
  const outcome = await mintPeerPairingCode.run(appAtomRegistry, { environmentId, input: access });
  return outcome._tag === "Success"
    ? Result.succeed(outcome.value)
    : Result.fail(squashAtomCommandFailure(outcome));
}
