import * as Effect from "effect/Effect";

import type { ServerSettingsService } from "../serverSettings.ts";

// Each grants or accepts access in one click, or is meant for people outside this server.
const NEVER_FRAMED_ROUTES = new Set(["connect-agent", "approve-agent", "guest"]);

/**
 * Whether the web app's router could open one of those pages for this path. It ignores case and
 * extra slashes and decodes once, dropping control characters, so this does too.
 */
export const isNeverFramedPath = (pathname: string) => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  const segments = decoded.replace(/[\x00-\x1f\x7f]/g, "").split(/[/\\]/);
  const route = segments.find((segment) => segment !== "");
  return route !== undefined && NEVER_FRAMED_ROUTES.has(route.toLowerCase());
};

/** The addresses that may show the app in a frame. Unreadable settings allow none. */
export const readEmbedOrigins = (settings: ServerSettingsService["Service"]) =>
  settings.getSettings.pipe(
    Effect.map((current) => current.embedOrigins),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
