import * as Effect from "effect/Effect";

import type { ServerSettingsService } from "../serverSettings.ts";

/** The addresses that may show the app in a frame. Unreadable settings allow none. */
export const readEmbedOrigins = (settings: ServerSettingsService["Service"]) =>
  settings.getSettings.pipe(
    Effect.map((current) => current.embedOrigins),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
