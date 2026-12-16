// oxlint-disable effecttsgo/node-builtin-import -- Sync IPC runs under Effect.runSync; Effect's Node FileSystem is async.
import * as NodeFS from "node:fs";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { parseLegacyAppearanceImport } from "../../appearance/LegacyAppearanceImport.ts";
import * as IpcChannels from "../channels.ts";
import { makeSyncIpcMethod } from "../DesktopIpc.ts";

export const getLegacyAppearanceImport = makeSyncIpcMethod({
  channel: IpcChannels.GET_LEGACY_APPEARANCE_IMPORT_CHANNEL,
  result: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
  handler: Effect.fn("desktop.ipc.appearanceImport.get")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const appearanceDir = environment.path.join(environment.stateDir, "appearance");
    for (const fileName of ["state.json", "state.last-good.json"]) {
      const filePath = environment.path.join(appearanceDir, fileName);
      const raw = yield* Effect.sync(() => {
        try {
          return NodeFS.readFileSync(filePath, "utf8");
        } catch {
          return null;
        }
      });
      if (raw === null) continue;
      const imported = parseLegacyAppearanceImport(raw);
      if (imported !== null) return imported.localStorageItems;
    }
    return null;
  }),
});
