import { mediaMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { isWindowsAbsolutePath } from "@t3tools/shared/path";

import { languageFromPath } from "./fileLanguage.ts";

const SLASH_PREFIXED_WINDOWS_DRIVE_PATTERN = /^\/[A-Za-z]:[\\/]/;
const RELATIVE_PATH_PREFIX_PATTERN = /^(~\/|\.{1,2}\/)/;
const RELATIVE_FILE_PATH_PATTERN =
  /^(?:[A-Za-z0-9._-]+(?: +[A-Za-z0-9._-]+)*\/)+[A-Za-z0-9._-]+(?: +[A-Za-z0-9._-]+)*(?::\d+){0,2}$/;
const RELATIVE_FILE_NAME_PATTERN =
  /^[A-Za-z0-9._-]+(?: +[A-Za-z0-9._-]+)*\.[A-Za-z0-9_-]+(?::\d+){0,2}$/;
const EXTERNAL_SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/;
const POSITION_SUFFIX_PATTERN = /:\d+(?::\d+)?$/;
const POSITION_SUFFIX_CAPTURE_PATTERN = /:(\d+)(?::(\d+))?$/;
const POSITION_HASH_PATTERN = /^#L(\d+)(?:C(\d+)|-L?\d+)?$/i;
const POSITION_ONLY_PATTERN = /^\d+(?::\d+)?$/;
const INLINE_CODE_DISQUALIFIER_PATTERN = /[\s`]/;
const PATH_SEPARATOR_PATTERN = /[\\/]/;
const FILE_EXTENSION_PATTERN = /\.[A-Za-z0-9_-]+$/;
// A final dot between digits marks a version or model id (`glm-5.3`,
// `Qwen2.5-Coder`), not an extension. `ls.1` and `libfoo.so.1` stay files.
const VERSION_SUFFIX_PATTERN = /\d\.\d[^.]*$/;
// Bare names in code spans become chips only with a file-type extension. Omits
// extensions that double as member names (`console.log`, `process.env`,
// `mutex.lock`, `schema.properties`).
const INLINE_CODE_COMMON_FILE_EXTENSIONS: Readonly<Record<string, true | undefined>> = {
  cfg: true,
  conf: true,
  csv: true,
  ini: true,
  jsonc: true,
  toml: true,
  tsv: true,
  txt: true,
};
const NUMERIC_DOTTED_PATTERN = /^\d+(?:\.\d+)+$/;
// Standard OS and dev-container roots; deliberately excludes app-route-ish
// prefixes like /app/ or /chat/ so SPA routes never read as files.
const POSIX_FILE_ROOT_PREFIXES = [
  "/Users/",
  "/home/",
  "/tmp/",
  "/var/",
  "/etc/",
  "/opt/",
  "/mnt/",
  "/Volumes/",
  "/private/",
  "/root/",
  "/usr/",
  "/bin/",
  "/sbin/",
  "/lib/",
  "/lib64/",
  "/srv/",
  "/dev/",
  "/proc/",
  "/sys/",
  "/run/",
  "/boot/",
  "/media/",
  "/workspace/",
  "/workspaces/",
] as const;
// `Name:digits` also matches `error:1`, `port:3000`, and `TODO:12`.
const EXTENSIONLESS_FILE_NAMES = new Set([
  "Makefile",
  "makefile",
  "GNUmakefile",
  "Dockerfile",
  "Containerfile",
  "Justfile",
  "justfile",
  "Rakefile",
  "Gemfile",
  "Procfile",
  "Brewfile",
  "Caddyfile",
  "Vagrantfile",
  "Jenkinsfile",
  "Podfile",
  "Fastfile",
  "BUILD",
  "WORKSPACE",
  "LICENSE",
  "LICENCE",
  "COPYING",
  "NOTICE",
  "AUTHORS",
  "CONTRIBUTORS",
  "CHANGELOG",
  "README",
  "CODEOWNERS",
]);
const SINGLE_LABEL_HOSTNAMES = new Set(["localhost"]);
// These allowlists avoid classifying dotted directories such as `conf.d/`
// or filenames such as `Makefile.in:12` as hosts.
const GENERIC_HOSTNAME_TLDS = new Set([
  "com",
  "net",
  "org",
  "io",
  "dev",
  "app",
  "ai",
  "co",
  "edu",
  "gov",
  "mil",
  "info",
  "biz",
  "xyz",
  "me",
  "tv",
  "cc",
  "gg",
  "chat",
  "cloud",
  "site",
  "online",
  "tech",
  "store",
  "link",
]);
// Country codes also name file extensions. A :line suffix makes `.pl`
// and `.pt` files more likely than hostnames.
const COUNTRY_HOSTNAME_TLDS = new Set([
  "uk",
  "de",
  "fr",
  "nl",
  "se",
  "no",
  "fi",
  "dk",
  "pl",
  "ch",
  "at",
  "be",
  "es",
  "it",
  "pt",
  "eu",
  "us",
  "ca",
  "au",
  "nz",
  "jp",
  "kr",
  "cn",
  "br",
  "ru",
  "mx",
  "ie",
  "cz",
  "tr",
  "sg",
  "hk",
]);

function looksLikeHostname(segment: string, hasPosition: boolean): boolean {
  if (segment.startsWith(".")) return false;
  const lowered = segment.toLowerCase();
  if (SINGLE_LABEL_HOSTNAMES.has(lowered)) return true;
  if (NUMERIC_DOTTED_PATTERN.test(segment)) return true;
  const labels = lowered.split(".");
  const lastLabel = labels.at(-1);
  if (labels.length < 2 || lastLabel === undefined) return false;
  if (GENERIC_HOSTNAME_TLDS.has(lastLabel)) return true;
  return !hasPosition && COUNTRY_HOSTNAME_TLDS.has(lastLabel);
}

/**
 * Picks path-shaped inline code for the client's markdown file-link resolver.
 * It does not resolve paths or turn plain prose and fenced code into links.
 */
export function inlineCodeFilePathCandidate(codeText: string): string | null {
  const trimmed = codeText.trim();
  if (trimmed.length === 0 || INLINE_CODE_DISQUALIFIER_PATTERN.test(trimmed)) return null;

  const candidate = isWindowsAbsolutePath(trimmed) ? trimmed : trimmed.replaceAll("\\", "/");
  const hasPosition = POSITION_SUFFIX_PATTERN.test(candidate);
  const withoutPosition = candidate.replace(POSITION_SUFFIX_PATTERN, "");
  if (
    withoutPosition.startsWith("/") &&
    !SLASH_PREFIXED_WINDOWS_DRIVE_PATTERN.test(candidate) &&
    /^\/[^/]+\/?$/.test(withoutPosition)
  ) {
    return null;
  }
  const basename =
    withoutPosition
      .replace(/[/\\]+$/, "")
      .split(/[\\/]/)
      .at(-1) ?? "";
  const extension = basename.slice(basename.lastIndexOf(".") + 1).toLowerCase();
  const hasKnownExtension =
    languageFromPath(basename) !== null ||
    INLINE_CODE_COMMON_FILE_EXTENSIONS[extension] === true ||
    (extension.length > 0 && mediaMimeTypeFromExtension(`.${extension}`) !== null);
  const hasPathSeparator = PATH_SEPARATOR_PATTERN.test(candidate);
  if (!hasPosition && !hasPathSeparator && !hasKnownExtension) return null;

  const hasExplicitPathShape =
    RELATIVE_PATH_PREFIX_PATTERN.test(candidate) ||
    candidate.startsWith("/") ||
    isWindowsAbsolutePath(candidate);
  if (!hasExplicitPathShape) {
    const firstSegment = withoutPosition.split("/")[0] ?? withoutPosition;
    if (looksLikeHostname(firstSegment, hasPosition)) return null;
    if (VERSION_SUFFIX_PATTERN.test(basename)) return null;
    if (!hasPosition && !FILE_EXTENSION_PATTERN.test(basename)) return null;
  }

  return candidate;
}

export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function normalizeMarkdownLinkDestination(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed;
}

/** Browser URL parsers write `C:/foo` as `/C:/foo` for file URLs. */
export function stripSlashPrefixedWindowsDrive(path: string): string {
  return SLASH_PREFIXED_WINDOWS_DRIVE_PATTERN.test(path) ? path.slice(1) : path;
}

export function splitMarkdownLinkSearchAndHash(value: string): {
  readonly path: string;
  readonly hash: string;
} {
  const hashIndex = value.indexOf("#");
  const pathWithSearch = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
  const hash = hashIndex >= 0 ? value.slice(hashIndex) : "";
  const queryIndex = pathWithSearch.indexOf("?");
  return {
    path: queryIndex >= 0 ? pathWithSearch.slice(0, queryIndex) : pathWithSearch,
    hash,
  };
}

/**
 * Turns a `file:` URL into a host path, still percent-encoded so callers that
 * decode every destination in one place do not decode file URLs twice. A
 * non-localhost authority becomes a UNC share.
 */
export function parseFileUrlHref(
  href: string,
): { readonly path: string; readonly hash: string } | null {
  try {
    const parsed = new URL(href);
    if (parsed.protocol.toLowerCase() !== "file:") return null;

    const uncHostname = parsed.hostname.toLowerCase() === "localhost" ? "" : parsed.hostname;
    const path = uncHostname
      ? `\\\\${uncHostname}${parsed.pathname.replaceAll("/", "\\")}`
      : parsed.pathname;
    if (path.length === 0) return null;
    return { path: stripSlashPrefixedWindowsDrive(path), hash: parsed.hash };
  } catch {
    return null;
  }
}

export interface FilePathPosition {
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
}

export function splitFilePathPosition(path: string, hash = ""): FilePathPosition {
  const suffixMatch = path.match(POSITION_SUFFIX_CAPTURE_PATTERN);
  const match = suffixMatch ?? hash.match(POSITION_HASH_PATTERN);
  if (!match?.[1]) return { path };

  const line = Number.parseInt(match[1], 10);
  const column = match[2] === undefined ? undefined : Number.parseInt(match[2], 10);
  return {
    path: suffixMatch ? path.slice(0, -suffixMatch[0].length) : path,
    ...(line > 0 ? { line } : {}),
    ...(column !== undefined && column > 0 ? { column } : {}),
  };
}

export function formatFilePathPosition(position: FilePathPosition): string {
  if (!position.line) return position.path;
  return `${position.path}:${position.line}${position.column ? `:${position.column}` : ""}`;
}

/** Keeps filename and destination-path labels compact without discarding prose. */
export function isMarkdownFileLinkLabel(label: string, href: string): boolean {
  const destination = parseMarkdownFileLink(href);
  if (!destination) return false;
  const normalize = (path: string) =>
    path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const labelPosition = splitFilePathPosition(label.trim());
  if (
    (labelPosition.line !== undefined && labelPosition.line !== destination.line) ||
    (labelPosition.column !== undefined && labelPosition.column !== destination.column)
  ) {
    return false;
  }
  let labelPath = normalize(labelPosition.path);
  let destinationPath = normalize(destination.path);
  if (labelPath.length === 0) return true;
  if (isWindowsAbsolutePath(destination.path)) {
    labelPath = labelPath.toLowerCase();
    destinationPath = destinationPath.toLowerCase();
  }
  return destinationPath === labelPath || destinationPath.endsWith(`/${labelPath}`);
}

export function isRelativeFilePath(path: string): boolean {
  return (
    RELATIVE_PATH_PREFIX_PATTERN.test(path) ||
    (!path.startsWith("/") && !isWindowsAbsolutePath(path))
  );
}

function looksLikePosixFilesystemPath(path: string): boolean {
  if (!path.startsWith("/")) return false;
  if (POSIX_FILE_ROOT_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if (POSITION_SUFFIX_PATTERN.test(path)) return true;
  const basename = path.slice(path.lastIndexOf("/") + 1);
  return EXTENSIONLESS_FILE_NAMES.has(basename) || FILE_EXTENSION_PATTERN.test(basename);
}

/**
 * Decides whether a decoded link destination is a file path rather than a route
 * or prose. Only a `:line` suffix the author wrote counts as evidence; a `#L`
 * anchor never turns `/chat/settings` into a file.
 */
function looksLikeFilePath(path: string, authoredPath: string): boolean {
  if (isWindowsAbsolutePath(path) || RELATIVE_PATH_PREFIX_PATTERN.test(path)) return true;
  if (path.startsWith("/")) return looksLikePosixFilesystemPath(authoredPath);
  if (EXTENSIONLESS_FILE_NAMES.has(path)) return true;
  return RELATIVE_FILE_PATH_PATTERN.test(authoredPath) || RELATIVE_FILE_NAME_PATTERN.test(path);
}

function hasExternalScheme(path: string): boolean {
  if (isWindowsAbsolutePath(path)) return false;
  const match = path.match(EXTERNAL_SCHEME_PATTERN);
  if (!match) return false;
  const rest = match[2] ?? "";
  if (rest.startsWith("//")) return true;
  return !POSITION_ONLY_PATTERN.test(rest);
}

export function parseMarkdownSandboxFileLink(href: string): FilePathPosition | null {
  const prefix = /^sandbox:(?=\/|[A-Za-z]:[\\/])/i.exec(href);
  if (!prefix) return null;

  const source = splitMarkdownLinkSearchAndHash(href.slice(prefix[0].length));
  const path = stripSlashPrefixedWindowsDrive(safeDecodeURIComponent(source.path.trim()));
  const hash = safeDecodeURIComponent(source.hash.trim());
  if (path.length === 0) return null;

  const position = splitFilePathPosition(path, hash);
  return looksLikeFilePath(position.path, path) ? position : null;
}

export function parseMarkdownFileLink(href: string): FilePathPosition | null {
  const normalized = normalizeMarkdownLinkDestination(href);
  if (normalized.length === 0 || normalized.startsWith("#") || normalized.startsWith("//")) {
    return null;
  }

  const sandboxLink = parseMarkdownSandboxFileLink(normalized);
  if (sandboxLink !== null) return sandboxLink;

  const source =
    (normalized.toLowerCase().startsWith("file:") ? parseFileUrlHref(normalized) : null) ??
    splitMarkdownLinkSearchAndHash(normalized);
  // A percent-encoded drive colon (`/c%3A/`) only becomes strippable once decoded.
  const path = stripSlashPrefixedWindowsDrive(safeDecodeURIComponent(source.path.trim()));
  const hash = safeDecodeURIComponent(source.hash.trim());
  if (path.length === 0 || hasExternalScheme(path)) return null;

  const position = splitFilePathPosition(path, hash);
  return looksLikeFilePath(position.path, path) ? position : null;
}

export function fileBasename(path: string): string {
  // A trailing separator is a valid way to write a directory. Trim it before
  // taking the final segment so the label is never empty.
  const trimmed = path.replace(/[/\\]+$/, "");
  if (trimmed.length === 0) return path;
  const separatorIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return separatorIndex >= 0 ? trimmed.slice(separatorIndex + 1) : trimmed;
}

export function workspaceRelativeFilePath(
  path: string,
  workspaceRoot: string | null | undefined,
): string | null {
  if (!workspaceRoot) return null;
  const normalizedPath = stripSlashPrefixedWindowsDrive(path.replaceAll("\\", "/"));
  const normalizedRoot = stripSlashPrefixedWindowsDrive(
    workspaceRoot.replaceAll("\\", "/"),
  ).replace(/\/+$/, "");
  const caseInsensitive = isWindowsAbsolutePath(stripSlashPrefixedWindowsDrive(workspaceRoot));
  const pathForCompare = caseInsensitive ? normalizedPath.toLowerCase() : normalizedPath;
  const rootForCompare = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
  if (pathForCompare.replace(/\/+$/, "") === rootForCompare) return ".";
  if (!pathForCompare.startsWith(`${rootForCompare}/`)) return null;
  return normalizedPath.slice(normalizedRoot.length + 1);
}

const BACKTICK_RUN_PATTERN = /`+/g;

function collectLineCodeSpans(line: string, spans: string[]) {
  const runs = line.includes("`") ? [...line.matchAll(BACKTICK_RUN_PATTERN)] : [];
  if (runs.length < 2) return;
  const runsByLength = new Map<number, number[]>();
  for (const [i, run] of runs.entries()) {
    const indexes = runsByLength.get(run[0].length);
    if (indexes) indexes.push(i);
    else runsByLength.set(run[0].length, [i]);
  }
  const cursorByLength = new Map<number, number>();
  let textStart = 0;
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i]!;
    let backslashes = 0;
    while (run.index - backslashes > textStart && line[run.index - backslashes - 1] === "\\") {
      backslashes += 1;
    }
    // An escaped backtick is literal outside code spans; only closers keep backslashes literal.
    const length = run[0].length - (backslashes % 2);
    const candidates = runsByLength.get(length) ?? [];
    let cursor = cursorByLength.get(length) ?? 0;
    while (cursor < candidates.length && candidates[cursor]! <= i) cursor += 1;
    cursorByLength.set(length, cursor);
    const close = candidates[cursor];
    if (length === 0 || close === undefined) continue;
    const span = line.slice(run.index + run[0].length, runs[close]!.index).trim();
    if (span) spans.push(span);
    i = close;
    textStart = runs[close]!.index + runs[close]![0].length;
  }
}

// A backtick fence's info string cannot contain a backtick: "```a```" is a code span.
const FENCE_OPENER_PATTERN = /^(`{3,}(?![^`]*`)|~{3,})/;
const FENCE_CLOSER_PATTERN = /^(`{3,}|~{3,}) *$/;
const LIST_MARKER_PATTERN = /^(?:[-+*]|(\d{1,9})[.)])( +|$)/;
const THEMATIC_BREAK_PATTERN = /^([-*_]) *(?:\1 *){2,}$/;
const ATX_HEADING_PATTERN = /^#{1,6}(?: |$)/;
const SETEXT_UNDERLINE_PATTERN = /^(?:=+|-+) *$/;
// What ends a paragraph, so a line starting with one is never its lazy continuation.
const PARAGRAPH_INTERRUPTION_PATTERN =
  /^(?:>|`{3,}(?![^`]*`)|~{3,}|(?:[-+*]|\d{1,9}[.)])(?: |$)|#{1,6}(?: |$)|([-*_]) *(?:\1 *){2,}$)/;

const FOOTNOTE_DEFINITION_PATTERN = /^\[\^(?:\\[\\[\]]|\\(?![\\[\]])|[^ \t\r\n\\[\]]){1,999}\]: */;
const TABLE_DELIMITER_PATTERN = /^\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;

const BLOCKQUOTE = 0;
// A recovered list block continues within the original code block's four-column prefix.
const RECOVERED_LIST_CODE = -4;

function tableColumnCount(row: string): number {
  const trimmed = row.trimEnd();
  let columns = 1;
  for (const match of trimmed.matchAll(/\\[\\|]|\|/g)) {
    if (match[0] === "|" && match.index > 0 && match.index < trimmed.length - 1) columns += 1;
  }
  return columns;
}

function isTableDelimiter(header: string, line: string): boolean {
  return (
    header.trimEnd() !== "|" &&
    /[|:]/.test(line) &&
    TABLE_DELIMITER_PATTERN.test(line) &&
    tableColumnCount(line) === tableColumnCount(header)
  );
}

function expandMarkdownLine(line: string): string {
  const source = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (!source.includes("\t")) return source;
  let column = 0;
  return source.replace(/\t|[^\t]+/g, (part) => {
    const expanded = part === "\t" ? " ".repeat(4 - (column % 4)) : part;
    column += expanded.length;
    return expanded;
  });
}

function markdownIndent(source: string, position: number): number {
  let indent = 0;
  while (source[position + indent] === " ") indent += 1;
  return indent;
}

function blockquoteContentStart(source: string, marker: number): number {
  return marker + (source[marker + 1] === " " ? 2 : 1);
}

function matchMarkdownContainers(
  source: string,
  containers: readonly number[],
  blankEndsItemAt = -1,
) {
  let position = 0;
  let matched = 0;
  for (const container of containers) {
    const indent = markdownIndent(source, position);
    const first = source[position + indent];
    if (container === BLOCKQUOTE) {
      if (indent > 3 || first !== ">") break;
      position = blockquoteContentStart(source, position + indent);
    } else if (first === undefined) {
      if (matched === blankEndsItemAt) break;
    } else if (indent >= Math.abs(container)) {
      position += Math.abs(container);
    } else {
      break;
    }
    matched += 1;
  }
  return { position, matched };
}

function recoveredListStartsWithParagraph(
  lines: readonly string[],
  index: number,
  header: string,
  containers: readonly number[],
): boolean {
  for (let next = index + 1; next < lines.length; next += 1) {
    const source = expandMarkdownLine(lines[next]!);
    const { position, matched } = matchMarkdownContainers(source, containers);
    if (matched < containers.length) break;
    const indent = markdownIndent(source, position);
    const content = source.slice(position + indent);
    if (!content || indent < 4) break;
    if (indent >= 8) continue;
    if (SETEXT_UNDERLINE_PATTERN.test(content)) return false;
    if (PARAGRAPH_INTERRUPTION_PATTERN.test(content) || FOOTNOTE_DEFINITION_PATTERN.test(content)) {
      break;
    }
    if (next === index + 1 && isTableDelimiter(`x ${header}`, content)) return false;
  }
  return true;
}

// Normalize lone CR without changing offsets or splitting CRLF into two line endings.
function normalizeLoneCarriageReturns(text: string): string {
  return text.replace(/\r(?!\n)/g, "\n");
}

function visitMarkdownLines(
  text: string,
  visit: (line: string, start: number, code: boolean, boundary?: "start" | "around") => void,
) {
  const containers: number[] = [];
  let fence: { marker: string; indented: boolean } | null = null;
  let paragraph = false;
  let indentedCode = false;
  let table: { depth: number; header?: string } | undefined;
  let emptyItemDepth = 0;
  let lineStart = 0;
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    const previousTable = table;
    table = undefined;
    const start = lineStart;
    lineStart += line.length + 1;
    const source = expandMarkdownLine(line);
    const containerCount = containers.length;
    const prefix = matchMarkdownContainers(source, containers, emptyItemDepth - 1);
    const { matched } = prefix;
    let { position } = prefix;
    emptyItemDepth = 0;
    let indent = 0;
    let content = "";
    const readIndent = () => {
      indent = markdownIndent(source, position);
      content = source.slice(position + indent);
    };
    readIndent();

    if (fence) {
      if (matched === containers.length) {
        if (content === "") continue;
        if (!fence.indented || indent >= 4) {
          visit(line, start, true);
          const closer = FENCE_CLOSER_PATTERN.exec(content)?.[1];
          if (
            closer?.startsWith(fence.marker[0]!) &&
            closer.length >= fence.marker.length &&
            (fence.indented || indent <= 3)
          ) {
            fence = null;
            paragraph = false;
          }
          continue;
        }
      }
      fence = null;
      paragraph = false;
    }

    if (matched < containers.length) {
      if (
        paragraph &&
        content !== "" &&
        containers.lastIndexOf(RECOVERED_LIST_CODE) < matched &&
        (indent >= 4 ||
          (!PARAGRAPH_INTERRUPTION_PATTERN.test(content) &&
            !FOOTNOTE_DEFINITION_PATTERN.test(content)))
      ) {
        visit(line, start, false);
        continue;
      }
      containers.length = matched;
      paragraph = false;
      indentedCode = false;
    }
    const interrupts = paragraph || indentedCode;
    const closedContainer = matched < containerCount;

    for (;;) {
      if (content === "") {
        paragraph = false;
        break;
      }
      const opener = FENCE_OPENER_PATTERN.exec(content)?.[1];
      if (indent >= 4) {
        if (!paragraph && !closedContainer) indentedCode = true;
        if (opener && (!paragraph || opener[0] === "`")) {
          fence = { marker: opener, indented: true };
          visit(line, start, true);
        } else {
          visit(line, start, !paragraph);
        }
        break;
      }
      indentedCode = false;
      if (opener) {
        fence = { marker: opener, indented: false };
        visit(line, start, true);
        break;
      }
      if (content[0] === ">") {
        containers.push(BLOCKQUOTE);
        position = blockquoteContentStart(source, position + indent);
        paragraph = false;
        readIndent();
        continue;
      }
      if (THEMATIC_BREAK_PATTERN.test(content)) {
        visit(line, start, true);
        paragraph = false;
        break;
      }
      const footnote = FOOTNOTE_DEFINITION_PATTERN.exec(content);
      if (footnote) {
        containers.push(4);
        position += indent + footnote[0].length;
        paragraph = false;
        readIndent();
        continue;
      }
      const item = LIST_MARKER_PATTERN.exec(content);
      const emptyItem = item?.[0].length === content.length;
      if (
        item &&
        !(interrupts && (emptyItem || (item[1] !== undefined && Number(item[1]) !== 1)))
      ) {
        const padding = item[2]!.length;
        const width = item[0].length - padding + (emptyItem || padding > 4 ? 1 : padding);
        containers.push(indent + width);
        if (emptyItem) emptyItemDepth = containers.length;
        position += indent + width;
        paragraph = false;
        readIndent();
        if (
          !emptyItem &&
          padding > 5 &&
          recoveredListStartsWithParagraph(lines, index, content, containers)
        ) {
          containers.push(RECOVERED_LIST_CODE);
          visit(line, start, false, "start");
          paragraph = true;
          break;
        }
        continue;
      }
      const heading =
        ATX_HEADING_PATTERN.test(content) || (paragraph && SETEXT_UNDERLINE_PATTERN.test(content));
      visit(line, start, false, heading ? "around" : paragraph ? undefined : "start");
      if (heading) {
        paragraph = false;
      } else if (
        previousTable?.depth === containers.length &&
        !closedContainer &&
        (previousTable.header === undefined || isTableDelimiter(previousTable.header, content))
      ) {
        table = { depth: containers.length };
        paragraph = false;
      } else {
        table = { depth: containers.length, header: content };
        paragraph = true;
      }
      break;
    }
  }
}

function markdownRunEndFinder(markdown: string, delimiter: RegExp) {
  let runStart = -1;
  let runEnd = -1;
  return (start: number) => {
    if (start >= runStart && start <= runEnd) return runEnd;
    delimiter.lastIndex = start;
    runStart = start;
    let match = delimiter.exec(markdown);
    while (match?.[0].length === 2 && match[0][0] === "\\") match = delimiter.exec(markdown);
    runEnd = match?.index ?? markdown.length;
    return runEnd;
  };
}

function markdownLinkTailScanner(markdown: string) {
  const whitespaceEnd = markdownRunEndFinder(markdown, /[^ \t\r\n\f\v]|\n[ \t\r]*\n/g);
  const doubleQuoteEnd = markdownRunEndFinder(markdown, /\\[\\"]|"|\n[ \t\r]*\n/g);
  const singleQuoteEnd = markdownRunEndFinder(markdown, /\\[\\']|'|\n[ \t\r]*\n/g);
  const parenthesisEnd = markdownRunEndFinder(markdown, /\\[\\()]|[()]|\n[ \t\r]*\n/g);
  const titleWhitespaceEnd = markdownRunEndFinder(markdown, /[^ \t\r\n\f\v]|\n[ \t\r]*\n/g);
  return (start: number) => {
    const end = whitespaceEnd(start);
    const quote = markdown[end];
    if (quote === ")") return end + 1;
    if (end === start || (quote !== '"' && quote !== "'" && quote !== "(")) return null;
    const titleEnd =
      quote === '"' ? doubleQuoteEnd : quote === "'" ? singleQuoteEnd : parenthesisEnd;
    const quoteEnd = titleEnd(end + 1);
    if (markdown[quoteEnd] !== (quote === "(" ? ")" : quote)) return null;
    const close = titleWhitespaceEnd(quoteEnd + 1);
    return markdown[close] === ")" ? close + 1 : null;
  };
}

const MAX_BARE_DESTINATION_PAREN_DEPTH = 32;

function bareMarkdownLinkDestinationEnd(markdown: string, start: number): number | null {
  const delimiter = /[\x01-\x20\x7f()\\]/g;
  delimiter.lastIndex = start;
  let depth = 0;
  while (true) {
    const index = delimiter.exec(markdown)?.index ?? markdown.length;
    const char = markdown[index];
    if (char === "\\") {
      if (/[()\\]/.test(markdown[index + 1] ?? "")) delimiter.lastIndex = index + 2;
    } else if (char === "(") {
      if (depth === MAX_BARE_DESTINATION_PAREN_DEPTH) return null;
      depth += 1;
    } else if (char === ")" && depth > 0) {
      depth -= 1;
    } else {
      return depth === 0 ? index : null;
    }
  }
}

export function markdownLinkDestinationScanner(markdown: string) {
  const whitespaceEnd = markdownRunEndFinder(markdown, /[^ \t\r\n\f\v]|\n[ \t\r]*\n/g);
  const angleEnd = markdownRunEndFinder(markdown, /\\[\\<>]|[<>\r\n]/g);
  const angleTail = markdownLinkTailScanner(markdown);
  const bareTail = markdownLinkTailScanner(markdown);
  return (start: number) => {
    if (markdown[start] !== "(") return null;
    const hrefStart = whitespaceEnd(start + 1);
    if (markdown[hrefStart] === "<") {
      const hrefEnd = angleEnd(hrefStart + 1);
      if (hrefEnd > hrefStart + 1 && markdown[hrefEnd] === ">") {
        const end = angleTail(hrefEnd + 1);
        if (end !== null) return { hrefStart: hrefStart + 1, hrefEnd, end };
      }
    }
    const hrefEnd = bareMarkdownLinkDestinationEnd(markdown, hrefStart);
    if (hrefEnd === null) return null;
    const end = bareTail(hrefEnd);
    return end === null ? null : { hrefStart, hrefEnd, end };
  };
}

const LINK_SCAN_BLOCK_PATTERN =
  / {4}|\t|```|~~~|#|>|\||:-|-:|[-*_=] *(?:[\r\n]|$)|(?:^|\n) {0,3}(?:[-+*]|\d{1,9}[.)])(?: |[\r\n]|$)|\[\^/;

function linkScanSource(text: string) {
  const boundaries: number[] = [];
  if (!LINK_SCAN_BLOCK_PATTERN.test(text)) return { markdown: text, boundaries };
  let blanked = "";
  let copied = 0;
  visitMarkdownLines(text, (line, start, code, boundary) => {
    if (boundary === "around") boundaries.push(start, start + line.length);
    else if (boundary === "start") boundaries.push(start);
    if (!code) return;
    blanked += text.slice(copied, start) + line.replace(/[^\r]/g, " ");
    copied = start + line.length;
  });
  return { markdown: blanked + text.slice(copied), boundaries };
}

function visitLinkTails(
  text: string,
  visit: (href: string, from: number, to: number, start: number, image: boolean) => void,
) {
  const { markdown, boundaries } = linkScanSource(text);
  const scanDestination = markdownLinkDestinationScanner(markdown);
  const paragraphEnd = markdownRunEndFinder(markdown, /\n[ \t\r]*\n/g);
  const closersByLength = new Map<number, { ends: number[]; next: number }>();
  for (const run of markdown.matchAll(/`+/g)) {
    const closers = closersByLength.get(run[0].length) ?? { ends: [], next: 0 };
    closers.ends.push(run.index + run[0].length);
    closersByLength.set(run[0].length, closers);
  }
  const bracket = /\\[!-/:-@[-`{-~]|!\[|[[\]]|`+|\n[ \t\r]*\n/g;
  const openers: Array<{ start: number; generation?: number }> = [];
  let generation = 0;
  let boundaryIndex = 0;
  for (let match = bracket.exec(markdown); match; match = bracket.exec(markdown)) {
    while ((boundaries[boundaryIndex] ?? Infinity) <= match.index) {
      openers.length = 0;
      boundaryIndex++;
    }
    const nextBoundary = boundaries[boundaryIndex] ?? markdown.length;
    if (match[0].startsWith("\\")) continue;
    if (match[0].startsWith("`")) {
      const length = match[0].length;
      const closers = closersByLength.get(length) ?? { ends: [], next: 0 };
      while ((closers.ends[closers.next] ?? Infinity) - length < bracket.lastIndex) closers.next++;
      const end = closers.ends[closers.next];
      if (
        end !== undefined &&
        end <= nextBoundary &&
        end - length <= paragraphEnd(bracket.lastIndex)
      ) {
        bracket.lastIndex = end;
      }
    } else if (match[0].startsWith("\n")) {
      openers.length = 0;
    } else if (match[0].endsWith("[")) {
      openers.push({ start: match.index, ...(match[0] === "![" ? {} : { generation }) });
    } else if (openers.length > 0) {
      const opener = openers.pop()!;
      const image = opener.generation === undefined;
      if (!image && opener.generation !== generation) continue;
      const destination = scanDestination(match.index + 1);
      if (!destination || destination.end > nextBoundary) continue;
      if (!image) generation++;
      bracket.lastIndex = destination.end;
      const href = markdown.slice(destination.hrefStart, destination.hrefEnd);
      visit(href, match.index + 1, destination.end, opener.start, image);
    }
  }
}

export function extractInlineCodeSpans(text: string): string[] {
  if (!text.includes("`")) return [];
  const markdown = normalizeLoneCarriageReturns(text);
  const links: Array<[number, number]> = [];
  if (markdown.includes("](")) {
    visitLinkTails(markdown, (_href, _from, end, start) => {
      while ((links.at(-1)?.[0] ?? -1) >= start) links.pop();
      links.push([start, end]);
    });
  }
  let masked = "";
  let copied = 0;
  for (const [start, end] of links) {
    masked += markdown.slice(copied, start) + markdown.slice(start, end).replaceAll("`", " ");
    copied = end;
  }
  const spans: string[] = [];
  const inlineMarkdown = copied > 0 ? masked + markdown.slice(copied) : undefined;
  visitMarkdownLines(markdown, (line, start, code) => {
    if (code) return;
    collectLineCodeSpans(inlineMarkdown?.slice(start, start + line.length) ?? line, spans);
  });
  return spans;
}

export function extractMarkdownLinkHrefs(text: string): string[] {
  const hrefs: Array<{ href: string; offset: number }> = [];
  visitLinkTails(normalizeLoneCarriageReturns(text), (href, from, _to, start, image) => {
    if (image) {
      while ((hrefs.at(-1)?.offset ?? -Infinity) > start) hrefs.pop();
    }
    if (href) hrefs.push({ href, offset: from });
  });
  return hrefs.map(({ href }) => href);
}
