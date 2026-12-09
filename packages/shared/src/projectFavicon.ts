export const PROJECT_FAVICON_FALLBACK_MARKER = "project-favicon-missing";

export function getProjectFaviconResourceKey(
  environmentId: string,
  workspaceRoot: string,
  faviconPath?: string | null,
) {
  return JSON.stringify([environmentId, workspaceRoot, faviconPath || null]);
}

// Lists read this for every row, and parsing with URL is slow and walks
// a whole inline data: favicon; the last path segment is all either caller needs.
function lastPathSegment(url: string): string {
  const end = url.search(/[?#]/);
  const path = end === -1 ? url : url.slice(0, end);
  return path.slice(path.lastIndexOf("/") + 1);
}

export function getProjectFaviconCacheKey(
  environmentId: string,
  workspaceRoot: string,
  url: string,
) {
  return JSON.stringify([environmentId, workspaceRoot, lastPathSegment(url)]);
}

export function isProjectFaviconFallbackUrl(url: string | null | undefined): boolean {
  if (!url || url.startsWith("data:")) return false;
  return lastPathSegment(url) === PROJECT_FAVICON_FALLBACK_MARKER;
}
