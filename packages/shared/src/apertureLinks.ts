import { parseUrl } from "./url.ts";

/** Aperture refuses a longer path, and one refused path would fail every link asked for with it. */
const MAX_PATH_LENGTH = 1024;
const RAW_PATH = /^https?:\/\/[^/?#]*([^?#]*)/i;
const UNSAFE = /[\\\p{Cc}]/u;

/** First segments of Aperture's own routes, which no entity is named after. */
const APERTURE_ROUTES: ReadonlySet<string> = new Set(
  (
    "api artifactsv2 assets auth brand dev device files fonts graphql healthz internal login " +
    "metrics oidc readyz scim sdk simple static vendor wandb-artifacts workers _next"
  ).split(" "),
);

const apertureBase = (webUrl: string): URL | null => {
  const base = parseUrl(webUrl.trim());
  return base !== null && /^https?:$/.test(base.protocol) ? base : null;
};

/** Path segments decoded once, or null when one is empty, malformed, or could climb out of its place. */
function decodeSegments(path: string): ReadonlyArray<string> | null {
  const trimmed = path.replace(/^\//, "").replace(/\/$/, "");
  if (trimmed === "") return [];
  const segments: string[] = [];
  for (const written of trimmed.split("/")) {
    let segment: string;
    try {
      segment = decodeURIComponent(written);
    } catch {
      return null;
    }
    // A run id may hold an escaped slash, so each side of one is checked too.
    if (segment === "" || UNSAFE.test(segment) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(segment)) {
      return null;
    }
    segments.push(segment);
  }
  return segments;
}

function namesObject(segments: ReadonlyArray<string>): boolean {
  switch (segments.length) {
    case 2:
      return true;
    case 4:
      return segments[2] === "runs" || segments[2] === "sweeps" || segments[2] === "machines";
    case 5:
      return segments[2] === "jobs";
    default:
      return false;
  }
}

/** Aperture's own page of a project or run names its entity in the query; people copy it from the address bar. */
function objectSegments(
  segments: ReadonlyArray<string>,
  source: string | null,
): ReadonlyArray<string> | null {
  if (segments[0] !== "shell") {
    return APERTURE_ROUTES.has(segments[0]?.toLowerCase() ?? "") ? null : segments;
  }
  const entity = decodeSegments(encodeURIComponent(source ?? ""));
  return segments[1] === "projects" && entity?.length === 1
    ? [...entity, ...segments.slice(2)]
    : null;
}

const encodePath = (segments: ReadonlyArray<string>) =>
  segments
    .map(
      (segment) =>
        "/" +
        // Parentheses would end a Markdown link early.
        encodeURIComponent(segment).replace(
          /[!'()*]/g,
          (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
        ),
    )
    .join("");

/** The object path an address under `webUrl` names, or null when it names none. */
export function parseApertureObjectHref(href: string, webUrl: string): string | null {
  const base = apertureBase(webUrl);
  const url = base === null ? null : parseUrl(href);
  if (base === null || url === null || url.origin !== base.origin) return null;
  if (url.username !== "" || url.password !== "" || UNSAFE.test(href)) return null;
  // Read as written: `URL` has already resolved any `..` by the time it reports a pathname.
  const segments = decodeSegments(RAW_PATH.exec(href)?.[1] ?? "");
  const baseSegments = decodeSegments(base.pathname);
  if (segments === null || baseSegments === null) return null;
  if (baseSegments.some((segment, index) => segments[index] !== segment)) return null;
  const object = objectSegments(
    segments.slice(baseSegments.length),
    url.searchParams.get("source"),
  );
  if (object === null || !namesObject(object)) return null;
  const path = encodePath(object);
  return path.length > MAX_PATH_LENGTH ? null : path;
}

/** The full web address of an object path, or null without a usable web URL. */
export function apertureObjectHref(path: string, webUrl: string): string | null {
  const base = apertureBase(webUrl);
  return base === null ? null : `${base.origin}${base.pathname.replace(/\/+$/, "")}${path}`;
}

export const apertureRunPath = (entity: string, project: string, runId: string): string =>
  encodePath([entity, project, "runs", runId]);
