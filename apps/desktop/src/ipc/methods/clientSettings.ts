import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { applyLanguage } from "../../i18n/messages.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import {
  mergeLegacyAppearanceTypography,
  parseLegacyAppearanceImport,
  type LegacyAppearanceImport,
} from "../../appearance/LegacyAppearanceImport.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopSnapShot from "../../snapShot/DesktopSnapShot.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CLIENT_SETTINGS_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(ClientSettingsSchema),
  handler: Effect.fn("desktop.ipc.clientSettings.get")(function* () {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const current = yield* clientSettings.get;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const markerPath = environment.path.join(environment.stateDir, "km-appearance-import-v1");
    const fileSystem = yield* FileSystem.FileSystem;
    const markerExists = yield* fileSystem
      .exists(markerPath)
      .pipe(Effect.catchTags({ PlatformError: () => Effect.succeed(false) }));
    if (markerExists) return Option.getOrNull(current);

    const appearanceDir = environment.path.join(environment.stateDir, "appearance");
    let imported: LegacyAppearanceImport | null = null;
    for (const fileName of ["state.json", "state.last-good.json"]) {
      const raw = yield* fileSystem
        .readFileString(environment.path.join(appearanceDir, fileName))
        .pipe(Effect.catchTags({ PlatformError: () => Effect.succeed(null) }));
      if (raw === null) continue;
      imported = parseLegacyAppearanceImport(raw);
      if (imported !== null) break;
    }
    if (imported === null) return Option.getOrNull(current);

    const settings = Option.getOrElse(current, () => DEFAULT_CLIENT_SETTINGS);
    const merged = mergeLegacyAppearanceTypography(settings, imported.typographyPreference);
    if (merged.changed) {
      const saved = yield* clientSettings.set(merged.settings).pipe(
        Effect.as(true),
        Effect.catchTags({
          DesktopClientSettingsWriteError: (cause) =>
            Effect.logWarning("Could not persist legacy appearance typography.", cause).pipe(
              Effect.as(false),
            ),
        }),
      );
      if (!saved) return Option.getOrNull(current);
    }

    yield* fileSystem.writeFileString(markerPath, "1").pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.logWarning(
            "Could not mark the legacy appearance typography import complete.",
            cause,
          ),
      }),
    );
    return Option.isSome(current) || merged.changed ? merged.settings : null;
  }),
});

export const setClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CLIENT_SETTINGS_CHANNEL,
  payload: ClientSettingsSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.clientSettings.set")(function* (settings) {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
    yield* clientSettings.set(settings);
    yield* snapShot.configure(settings);
    yield* applyLanguage(settings.language);
  }),
});
