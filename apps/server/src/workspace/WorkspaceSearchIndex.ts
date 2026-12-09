// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

import type {
  DirItem,
  DirSearchResult,
  FileItem,
  FileFinder as FileFinderType,
  GrepCursor,
  GrepResult,
  MixedItem,
  MixedSearchResult,
  Result,
  SearchResult,
} from "@ff-labs/fff-node";
import type * as FffModule from "@ff-labs/fff-node";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as LayerMap from "effect/LayerMap";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";

import type {
  ProjectEntry,
  ProjectEntryKind,
  ProjectListEntriesResult,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesResult,
} from "@t3tools/contracts";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/filePreview";

type GrepMatch = GrepResult["items"][number];

// fff-node stays external to the CLI bundle because it dlopens a native
// library. A static `import` of an external package is a hard error inside a
// Node single-executable (only built-ins resolve there), so load it through
// `require`, which reads from the real filesystem in every runtime.
// The `require` export comes from our pnpm patch; npm installs of the fork
// CLI get the stock import-only export map, so resolve the entry the way
// `import` would and require that file directly.
const requireForFff = NodeModule.createRequire(import.meta.url);
let fff: typeof FffModule;
try {
  fff = requireForFff("@ff-labs/fff-node");
} catch (error) {
  if (
    !(error instanceof Error && "code" in error && error.code === "ERR_PACKAGE_PATH_NOT_EXPORTED")
  ) {
    throw error;
  }
  fff = requireForFff(NodeURL.fileURLToPath(import.meta.resolve("@ff-labs/fff-node")));
}
const { FileFinder } = fff;

const WORKSPACE_INDEX_MAX_ENTRIES = 25_000;
const WORKSPACE_INDEX_PAGE_SIZE = WORKSPACE_INDEX_MAX_ENTRIES + 2;
const WORKSPACE_INDEX_SCAN_TIMEOUT = "15 seconds";
const WORKSPACE_INDEX_SCAN_TIMEOUT_MS = 15_000;
const WORKSPACE_INDEX_IDLE_TTL = "15 minutes";
const CONTENT_SEARCH_TIME_BUDGET_MS = 250;
const CONTENT_SEARCH_MAX_MATCHES_PER_FILE = 100;

export class WorkspaceSearchIndexCreateFailed extends Schema.TaggedError<WorkspaceSearchIndexCreateFailed>()(
  "WorkspaceSearchIndexCreateFailed",
  {
    cwd: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to create the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexScanTimedOut extends Schema.TaggedError<WorkspaceSearchIndexScanTimedOut>()(
  "WorkspaceSearchIndexScanTimedOut",
  {
    cwd: Schema.String,
    timeout: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace search index for '${this.cwd}' did not finish scanning within ${this.timeout}`;
  }
}

export class WorkspaceSearchIndexSearchFailed extends Schema.TaggedError<WorkspaceSearchIndexSearchFailed>()(
  "WorkspaceSearchIndexSearchFailed",
  {
    cwd: Schema.String,
    queryLength: Schema.Number,
    pageSize: Schema.Number,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Workspace search failed for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexRefreshFailed extends Schema.TaggedError<WorkspaceSearchIndexRefreshFailed>()(
  "WorkspaceSearchIndexRefreshFailed",
  {
    cwd: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to refresh the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndexDestroyFailed extends Schema.TaggedError<WorkspaceSearchIndexDestroyFailed>()(
  "WorkspaceSearchIndexDestroyFailed",
  {
    cwd: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to destroy the workspace search index for '${this.cwd}'.`;
  }
}

export class WorkspaceSearchIndex extends Context.Service<
  WorkspaceSearchIndex,
  {
    readonly list: () => Effect.Effect<ProjectListEntriesResult, WorkspaceSearchIndexSearchFailed>;
    readonly search: (
      query: string,
      limit: number,
      kind?: ProjectEntryKind,
      imageOnly?: boolean,
    ) => Effect.Effect<ProjectSearchEntriesResult, WorkspaceSearchIndexSearchFailed>;
    readonly searchContents: (
      input: Omit<ProjectSearchContentsInput, "cwd">,
    ) => Effect.Effect<ProjectSearchContentsResult, WorkspaceSearchIndexSearchFailed>;
    readonly refresh: () => Effect.Effect<void, WorkspaceSearchIndexRefreshFailed>;
  }
>()("t3/workspace/WorkspaceSearchIndex") {}

function toPosixPath(input: string, separator: string): string {
  return input.replaceAll(separator, "/");
}

function trimDirectorySeparator(input: string): string {
  return input.endsWith("/") ? input.slice(0, -1) : input;
}

function parentPathOf(input: string): string | undefined {
  const separatorIndex = input.lastIndexOf("/");
  return separatorIndex === -1 ? undefined : input.slice(0, separatorIndex);
}

function toProjectEntry(item: MixedItem, separator: string): ProjectEntry | null {
  const normalizedPath = trimDirectorySeparator(toPosixPath(item.item.relativePath, separator));
  if (!normalizedPath) {
    return null;
  }

  return {
    path: normalizedPath,
    kind: item.type,
  };
}

function toFileEntry(item: FileItem, separator: string): ProjectEntry | null {
  const normalizedPath = trimDirectorySeparator(toPosixPath(item.relativePath, separator));
  return normalizedPath ? { path: normalizedPath, kind: "file" } : null;
}

function toDirectoryEntry(item: DirItem, separator: string): ProjectEntry | null {
  const normalizedPath = trimDirectorySeparator(toPosixPath(item.relativePath, separator));
  return normalizedPath ? { path: normalizedPath, kind: "directory" } : null;
}

function mapFileSearchResult(
  result: SearchResult,
  limit: number,
  separator: string,
  imageOnly = false,
): ProjectSearchEntriesResult {
  const entries = result.items.flatMap((item) => {
    const entry = toFileEntry(item, separator);
    return entry && (!imageOnly || isWorkspaceImagePreviewPath(entry.path)) ? [entry] : [];
  });
  return {
    entries: entries.slice(0, limit),
    truncated: entries.length > limit || result.totalMatched > result.items.length,
  };
}

function mapDirectorySearchResult(
  result: DirSearchResult,
  limit: number,
  separator: string,
): ProjectSearchEntriesResult {
  const entries = result.items.flatMap((item) => {
    const entry = toDirectoryEntry(item, separator);
    return entry ? [entry] : [];
  });
  const rootDirectoryCount = result.items.some((item) => item.relativePath.length === 0) ? 1 : 0;
  return {
    entries: entries.slice(0, limit),
    truncated: result.totalMatched - rootDirectoryCount > limit,
  };
}

function mapMixedSearchResult(
  result: MixedSearchResult,
  limit: number,
  separator: string,
): { readonly entries: ProjectEntry[]; readonly truncated: boolean } {
  const entries: ProjectEntry[] = [];
  for (const item of result.items) {
    const entry = toProjectEntry(item, separator);
    if (entry) {
      entries.push(entry);
    }
    if (entries.length >= limit) {
      break;
    }
  }

  const rootDirectoryCount = result.items.some(
    (item) => item.type === "directory" && item.item.relativePath.length === 0,
  )
    ? 1
    : 0;
  return {
    entries,
    truncated: result.totalMatched - rootDirectoryCount > limit,
  };
}

const WORD_CHARACTER = /[\p{Letter}\p{Mark}\p{Number}_]/u;

function codePointAt(line: string, index: number): string | undefined {
  const codePoint = line.codePointAt(index);
  return codePoint === undefined ? undefined : String.fromCodePoint(codePoint);
}

function codePointBefore(line: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const previousCodeUnit = line.charCodeAt(index - 1);
  const previousIndex =
    previousCodeUnit >= 0xdc00 && previousCodeUnit <= 0xdfff ? index - 2 : index - 1;
  return codePointAt(line, previousIndex);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildContentSearchQuery(input: Omit<ProjectSearchContentsInput, "cwd">): {
  readonly searchQuery: string;
  readonly regexMode: boolean;
} {
  if (input.caseSensitive) {
    return { searchQuery: input.query, regexMode: input.useRegex };
  }
  if (input.useRegex) return { searchQuery: `(?i)${input.query}`, regexMode: true };
  return hasNonAsciiCapital(input.query) && !/(?:^|\s)!|[*?{]/.test(input.query)
    ? { searchQuery: foldAsciiAndCapitals(input.query), regexMode: true }
    : { searchQuery: input.query.toLowerCase(), regexMode: false };
}

// fff folds ASCII letters only, so a lowered `Ü` or `О` would miss the very text that was typed.
// Queries with filter words (`*.ts`, `!dist`) stay plain, as fff reads those itself.
const hasNonAsciiCapital = (query: string) =>
  Array.from(query).some((letter) => letter > "\x7f" && letter.toLowerCase() !== letter);

// ASCII letters fold as in plain search; any other capital finds itself or its lowercase form.
// `Σ` also finds the final `ς`, which lowering the whole query used to produce at a word's end.
function foldAsciiAndCapitals(query: string): string {
  return Array.from(query, (letter) => {
    if (/[a-z]/i.test(letter)) return `[${letter.toLowerCase()}${letter.toUpperCase()}]`;
    const lower = letter.toLowerCase();
    if (lower === letter) return escapeRegExp(letter);
    const forms = letter === "Σ" ? [letter, lower, "ς"] : [letter, lower];
    return `(?:${forms.map(escapeRegExp).join("|")})`;
  }).join("");
}

const ASCII_WORD = /^\w+$/;
const BARE_WORD = /^[\p{Letter}\p{Mark}\p{Number}_]+$/u;
const REGEX_ASSERTIONS_ONLY = /^(?:[$^]|\\[AbBz])*$/;
const REGEX_WORD_BRANCH = /^(?:[\p{Letter}\p{Mark}\p{Number}_]\+?)+$/u;

function simplifyWholeWordRegex(query: string): string | undefined {
  const branches = query.split("|").filter((branch) => !REGEX_ASSERTIONS_ONLY.test(branch));
  if (branches.length > 1 && branches.every((branch) => BARE_WORD.test(branch))) {
    // fff picks the first alternative before the whole-word filter can reject a prefix.
    return branches.toSorted((left, right) => right.length - left.length).join("|");
  }
  return branches.every((branch) => REGEX_WORD_BRANCH.test(branch))
    ? branches.join("|")
    : undefined;
}

// fff's regexes search bytes and have no lookaround, so the edges of a non-ASCII word are spelled
// out: the line's edge, a character that is not a word character, or bytes that are not UTF-8.
// Those decode to U+FFFD, which the JS word check takes for a boundary. No class may match the
// newline: fff's searcher takes it that a match stays within its line.
const CONTINUATION = String.raw`[\x80-\xBF]`;
const NON_WORD = String.raw`(?u:[^\p{L}\p{M}\p{N}_\x0a])`;
const BAD_SECOND_OF_3 = String.raw`(?:\xE0[\x80-\x9F]|\xED[\xA0-\xBF])`;
const BAD_SECOND_OF_4 = String.raw`(?:\xF0[\x80-\x8F]|\xF4[\x90-\xBF])`;
// Bytes before the word that do not end a character: a lead byte, or continuation bytes that are
// too few or too many for the byte in front of them.
// Avoid `{m,n}` range quantifiers here so fff-node 0.9.x does not treat the token as a `{a,b}` glob.
const ILL_FORMED_BEFORE = [
  String.raw`[\xC0-\xFF]`,
  String.raw`(?:^|[^\x80-\xBF\xC2-\xF4\x0a])${CONTINUATION}${CONTINUATION}?${CONTINUATION}?`,
  String.raw`[\xC2-\xDF]${CONTINUATION}${CONTINUATION}${CONTINUATION}?`,
  String.raw`[\xE0-\xEF](?:${CONTINUATION}|${CONTINUATION}{3})`,
  String.raw`[\xF0-\xF4]${CONTINUATION}${CONTINUATION}?`,
  String.raw`${CONTINUATION}{4}`,
  String.raw`${BAD_SECOND_OF_3}${CONTINUATION}`,
  String.raw`${BAD_SECOND_OF_4}${CONTINUATION}{2}`,
].join("|");
// Bytes after the word that do not start a character: a byte that leads nothing, or a lead byte
// without its continuation bytes.
const NO_CONTINUATION = String.raw`(?:$|[^\x80-\xBF\x0a])`;
const ILL_FORMED_AFTER = [
  String.raw`[\x80-\xC1\xF5-\xFF]`,
  String.raw`[\xC2-\xF4]${NO_CONTINUATION}`,
  String.raw`[\xE0-\xF4]${CONTINUATION}${NO_CONTINUATION}`,
  String.raw`[\xF0-\xF4]${CONTINUATION}{2}${NO_CONTINUATION}`,
  BAD_SECOND_OF_3,
  BAD_SECOND_OF_4,
].join("|");
const WORD_START = `(?:^|${NON_WORD}|${ILL_FORMED_BEFORE})`;
const WORD_END = `(?:$|${NON_WORD}|${ILL_FORMED_AFTER})`;

interface WholeWordPrefilter {
  // The regex fff searches with, which leaves out lines that hold the word only inside longer ones.
  readonly pattern: string;
  // Finds the word in a returned line; fff's own ranges for `pattern` take in the edges.
  readonly word: RegExp;
  // `pattern` with the edges the JS word check takes, for lines it cannot see in full.
  readonly exact: string;
}

// A whole-word search for a bare word asks fff for the word itself, so substring hits are dropped
// natively instead of filling pages, and a file's 100 matches, with lines the JS check then discards.
function buildWholeWordPrefilter(
  input: Omit<ProjectSearchContentsInput, "cwd">,
): WholeWordPrefilter | undefined {
  if (!input.wholeWord || input.useRegex) return undefined;
  if (ASCII_WORD.test(input.query)) {
    const flags = `${input.caseSensitive ? "" : "i"}-u`;
    return {
      // `-u` keeps `\b` and `i` to ASCII: plain search does not fold `ſ` or `K`, and any non-ASCII
      // neighbour stays a candidate.
      pattern: `(?${flags})\\b${input.query}\\b`,
      // No `u` flag: with it, `i` would fold `ſ` and `K` onto ASCII letters.
      word: new RegExp(input.query, input.caseSensitive ? "g" : "gi"),
      exact: `${WORD_START}(?${flags}:${input.query})${WORD_END}`,
    };
  }
  if (!BARE_WORD.test(input.query)) return undefined;
  const { searchQuery } = buildContentSearchQuery(input);
  // As plain search does: fff folds ASCII letters only, and not at all while an uppercase
  // character is left in the lowercased query.
  const word =
    input.caseSensitive || hasNonAsciiCapital(input.query) || /\p{Uppercase}/u.test(searchQuery)
      ? searchQuery
      : searchQuery.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
  const pattern = `${WORD_START}${word}${WORD_END}`;
  return { pattern, word: new RegExp(word, "gu"), exact: pattern };
}

// Patterns that only match word characters need the exact outer boundaries. Other patterns can
// match punctuation at either edge, so include the native boundary assertion for those matches.
function buildWholeWordRegex(searchQuery: string, wordOnly: boolean): string {
  if (wordOnly) return String.raw`\x00{0}${WORD_START}(?:${searchQuery})${WORD_END}`;
  return String.raw`\x00{0}(?:(?u:\b)|${WORD_START})(?:${searchQuery})(?:(?u:\b)|${WORD_END})`;
}

// Edges for the search itself, so lines that hold the regex only inside longer words do not use up
// a file's 100 matches. They are zero-width, so the ranges fff reports stay the regex's own, and
// they fail only between two ASCII word characters: every edge the JS word check takes passes, and
// that check still decides on a neighbour that is not ASCII.
const REGEX_WORD_START = String.raw`(?-u:\b{start-half}|\b)`;
const REGEX_WORD_END = String.raw`(?-u:\b{end-half}|\b)`;

// fff takes filter words (`*.ts`, `!dist`, `src/`, `{a,b}.ts`, `type:rust`) out of a query word by
// word before it compiles the rest. Wrapping changes the first and last word, so a query is wrapped
// only when both are search text either way. A word that starts with a backslash is never a filter
// to fff, hence the leading `\x00{0}`, which matches nothing.
function buildWholeWordRegexPrefilter(searchQuery: string): string | undefined {
  // Rust and JS disagree on whether U+0085 and U+FEFF are whitespace. With the `x` flag, a `#`
  // comment would take in the closing edge.
  if (/[\u0085\uFEFF]|\(\?[A-Za-z-]*x/.test(searchQuery)) return undefined;
  const words = searchQuery.trim().split(/\s+/);
  const first = words[0];
  const last = words.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const isFilterWord = (word: string) => {
    const braces = /\{(.*)\}/s.exec(word)?.[1] ?? "";
    return /^[*!]|\/|^type:/.test(word) || (braces.includes(",") && /[A-Za-z]/.test(braces));
  };
  if (isFilterWord(first) || isFilterWord(last)) return undefined;
  // The wrapped last word ends in the edge's braces, which would make a glob of `{2,`.
  if (words.length > 1 && /\{.*,/s.test(last)) return undefined;
  return String.raw`\x00{0}${REGEX_WORD_START}(?:${words.join(" ")})${REGEX_WORD_END}`;
}

// fff cuts `lineContent` at this many bytes, at a character boundary, and reports no ranges past it.
const FFF_LINE_PREVIEW_BYTES = 512;

function mayHaveMoreLineContent(line: string): boolean {
  return Buffer.byteLength(line) > FFF_LINE_PREVIEW_BYTES - 4;
}

// The JS word check decides, on every hit in the line.
function findWordRanges(
  line: string,
  word: RegExp,
): Array<{ readonly start: number; readonly end: number }> {
  return Array.from(line.matchAll(word), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function mapContentMatchRanges(
  line: string,
  byteRanges: ReadonlyArray<readonly [number, number]>,
  rawLine?: Buffer,
): Array<{ readonly start: number; readonly end: number }> {
  const lineBytes = rawLine ?? Buffer.from(line);
  const toStringIndex = (byteOffset: number) =>
    Math.min(
      line.length,
      lineBytes.subarray(0, Math.max(0, Math.min(lineBytes.length, byteOffset))).toString().length,
    );
  return byteRanges.map(([startByte, endByte]) => ({
    start: toStringIndex(startByte),
    end: toStringIndex(endByte),
  }));
}

// fff reports raw file byte offsets in matchRanges, while invalid UTF-8 expands to 3-byte U+FFFD in lineContent.
const readRawLinesForMatches = Effect.fn("WorkspaceSearchIndex.readRawLinesForMatches")(function* (
  cwd: string,
  path: Path.Path,
  items: ReadonlyArray<GrepMatch>,
  byteLimit = FFF_LINE_PREVIEW_BYTES,
) {
  return yield* Effect.promise(async (signal) => {
    const rawLines = new Map<GrepMatch, Buffer>();
    const buffer = Buffer.allocUnsafe(byteLimit);
    for (const [relativePath, fileMatches] of Map.groupBy(items, (match) => match.relativePath)) {
      if (signal.aborted) break;
      try {
        const handle = await NodeFSP.open(path.join(cwd, relativePath), "r");
        try {
          for (const match of fileMatches) {
            let read = 0;
            while (read < buffer.length && !signal.aborted) {
              const { bytesRead } = await handle.read(
                buffer,
                read,
                buffer.length - read,
                match.byteOffset + read,
              );
              if (bytesRead === 0) break;
              read += bytesRead;
            }
            if (signal.aborted) break;
            const slice = buffer.subarray(0, read);
            const lf = slice.indexOf(0x0a);
            const atLineEnd = lf !== -1 || read < buffer.length;
            let raw = lf === -1 ? slice : slice.subarray(0, lf);
            if (atLineEnd) while (raw.at(-1) === 0x0d) raw = raw.subarray(0, -1);
            const decoded = raw.toString("utf8");
            const mayBeTruncated = !atLineEnd || byteLimit > FFF_LINE_PREVIEW_BYTES;
            if (
              (mayBeTruncated
                ? decoded.startsWith(match.lineContent)
                : decoded === match.lineContent) &&
              match.matchRanges.every(([, end]) => end <= raw.length)
            ) {
              rawLines.set(match, Buffer.from(raw));
            }
          }
        } finally {
          await handle.close();
        }
      } catch {
        // File vanished or became unreadable; fall back to decoded lineContent bytes.
      }
    }
    return rawLines;
  });
});

/**
 * Whole-word filtering happens after the grep rather than by wrapping the
 * pattern in boundary regex: consuming boundaries such as `(?:^|\W)` swallow
 * the separator between adjacent matches and widen the reported ranges, and
 * `\b` cannot match punctuation-edged queries at all. Matching VS Code, a
 * match edge is a word boundary when it touches the line edge, the
 * neighbouring character is not a word character, or the match's own edge
 * character is not a word character.
 */
function isWholeWordRange(
  line: string,
  range: { readonly start: number; readonly end: number },
): boolean {
  if (range.end <= range.start) return false;
  const isWord = (character: string | undefined) =>
    character !== undefined && WORD_CHARACTER.test(character);
  const leftIsBoundary =
    range.start === 0 ||
    !isWord(codePointBefore(line, range.start)) ||
    !isWord(codePointAt(line, range.start));
  const rightIsBoundary =
    range.end >= line.length ||
    !isWord(codePointAt(line, range.end)) ||
    !isWord(codePointBefore(line, range.end));
  return leftIsBoundary && rightIsBoundary;
}

function withDirectoryAncestors(entries: ReadonlyArray<ProjectEntry>): ProjectEntry[] {
  const entryByPath = new Map(entries.map((entry) => [entry.path, entry]));
  for (const entry of entries) {
    let parentPath = parentPathOf(entry.path);
    while (parentPath) {
      if (!entryByPath.has(parentPath)) {
        entryByPath.set(parentPath, { path: parentPath, kind: "directory" });
      }
      parentPath = parentPathOf(parentPath);
    }
  }
  return [...entryByPath.values()];
}

const createFinder = Effect.fn("WorkspaceSearchIndex.createFinder")(function* (
  cwd: string,
  variant: WorkspaceSearchIndexVariant,
) {
  const result = yield* Effect.try({
    try: () =>
      FileFinder.create({
        basePath: cwd,
        disableMmapCache: true,
        // Content indexing costs scan CPU and memory, so only the on-demand
        // content-search index pays for it; path-only consumers (file tree,
        // composer path search, file picker) keep the lightweight index.
        disableContentIndexing: variant !== "content",
        aiMode: false,
        enableFsRootScanning: true,
        enableHomeDirScanning: true,
      }),
    catch: (cause) =>
      new WorkspaceSearchIndexCreateFailed({
        cwd,
        reason: "FileFinder.create threw unexpectedly.",
        cause,
      }),
  });
  if (result.ok) return result.value;
  return yield* new WorkspaceSearchIndexCreateFailed({
    cwd,
    reason: result.error,
  });
});

const waitForIndexReady = Effect.fn("WorkspaceSearchIndex.waitForIndexReady")(function* <E>(
  cwd: string,
  finder: FileFinderType,
  onFailure: (input: { readonly reason: string; readonly cause?: unknown }) => E,
): Effect.fn.Return<void, E | WorkspaceSearchIndexScanTimedOut> {
  const result = yield* Effect.tryPromise({
    try: () => finder.waitForIndexReady(WORKSPACE_INDEX_SCAN_TIMEOUT_MS),
    catch: (cause) =>
      onFailure({
        reason: "FileFinder.waitForIndexReady rejected unexpectedly.",
        cause,
      }),
  });
  if (!result.ok) {
    return yield* Effect.fail(onFailure({ reason: result.error }));
  }
  if (!result.value) {
    return yield* new WorkspaceSearchIndexScanTimedOut({
      cwd,
      timeout: WORKSPACE_INDEX_SCAN_TIMEOUT,
    });
  }
});

export const make = Effect.fn("WorkspaceSearchIndex.make")(function* (
  cwd: string,
  variant: WorkspaceSearchIndexVariant = "paths",
) {
  const path = yield* Path.Path;
  const finder = yield* Effect.acquireRelease(createFinder(cwd, variant), (finder) =>
    Effect.try({
      try: () => finder.destroy(),
      catch: (cause) => new WorkspaceSearchIndexDestroyFailed({ cwd, cause }),
    }).pipe(Effect.orDie),
  );
  let initialScanTimedOut = false;
  yield* waitForIndexReady(
    cwd,
    finder,
    ({ reason, cause }) =>
      new WorkspaceSearchIndexCreateFailed({
        cwd,
        reason,
        cause,
      }),
  ).pipe(
    Effect.catchTags({
      WorkspaceSearchIndexScanTimedOut: (error) =>
        variant === "paths"
          ? Effect.sync(() => {
              initialScanTimedOut = true;
            })
          : Effect.fail(error),
    }),
  );

  const hasIncompleteInitialScan = () => initialScanTimedOut && finder.isScanning();

  const runSearch = Effect.fn("WorkspaceSearchIndex.runSearch")(function* <A>(
    query: string,
    pageSize: number,
    operation: "directorySearch" | "fileSearch" | "grep" | "mixedSearch",
    execute: () => Result<A>,
  ): Effect.fn.Return<A, WorkspaceSearchIndexSearchFailed> {
    const result = yield* Effect.try({
      try: execute,
      catch: (cause) =>
        new WorkspaceSearchIndexSearchFailed({
          cwd,
          queryLength: query.length,
          pageSize,
          reason: `FileFinder.${operation} threw unexpectedly.`,
          cause,
        }),
    });
    if (!result.ok) {
      return yield* new WorkspaceSearchIndexSearchFailed({
        cwd,
        queryLength: query.length,
        pageSize,
        reason: result.error,
      });
    }
    return result.value;
  });

  const refresh: WorkspaceSearchIndex["Service"]["refresh"] = Effect.fn(
    "WorkspaceSearchIndex.refresh",
  )(function* () {
    const result = yield* Effect.try({
      try: () => finder.scanFiles(),
      catch: (cause) =>
        new WorkspaceSearchIndexRefreshFailed({
          cwd,
          reason: "FileFinder.scanFiles threw unexpectedly.",
          cause,
        }),
    });
    if (!result.ok) {
      return yield* new WorkspaceSearchIndexRefreshFailed({
        cwd,
        reason: result.error,
      });
    }
    // A rescan that outlasts the wait keeps running, and the finder answers
    // from its previous index until it finishes, so the index stays usable.
    yield* waitForIndexReady(
      cwd,
      finder,
      ({ reason, cause }) =>
        new WorkspaceSearchIndexRefreshFailed({
          cwd,
          reason,
          cause,
        }),
    ).pipe(Effect.catchTags({ WorkspaceSearchIndexScanTimedOut: () => Effect.void }));
  });

  const list: WorkspaceSearchIndex["Service"]["list"] = Effect.fn("WorkspaceSearchIndex.list")(
    function* () {
      const incompleteBeforeQuery = hasIncompleteInitialScan();
      const result = yield* runSearch("", WORKSPACE_INDEX_PAGE_SIZE, "mixedSearch", () =>
        finder.mixedSearch("", { pageSize: WORKSPACE_INDEX_PAGE_SIZE }),
      );
      const mapped = mapMixedSearchResult(result, WORKSPACE_INDEX_MAX_ENTRIES, path.sep);
      const sortedEntries = withDirectoryAncestors(mapped.entries).toSorted((left, right) =>
        left.path.localeCompare(right.path),
      );
      const entries = sortedEntries.slice(0, WORKSPACE_INDEX_MAX_ENTRIES);
      return {
        entries,
        truncated:
          incompleteBeforeQuery || mapped.truncated || entries.length < sortedEntries.length,
      };
    },
  );

  const search: WorkspaceSearchIndex["Service"]["search"] = Effect.fn(
    "WorkspaceSearchIndex.search",
  )(function* (query, limit, kind, imageOnly) {
    const pageSize = imageOnly ? WORKSPACE_INDEX_PAGE_SIZE : Math.max(1, limit + 1);
    const incompleteBeforeQuery = hasIncompleteInitialScan();
    if (kind === "file" || imageOnly) {
      const result = yield* runSearch(query, pageSize, "fileSearch", () =>
        finder.fileSearch(query, { pageSize }),
      );
      const mapped = mapFileSearchResult(result, limit, path.sep, imageOnly);
      return { ...mapped, truncated: incompleteBeforeQuery || mapped.truncated };
    }
    if (kind === "directory") {
      const result = yield* runSearch(query, pageSize, "directorySearch", () =>
        finder.directorySearch(query, { pageSize }),
      );
      const mapped = mapDirectorySearchResult(result, limit, path.sep);
      return { ...mapped, truncated: incompleteBeforeQuery || mapped.truncated };
    }
    const result = yield* runSearch(query, pageSize, "mixedSearch", () =>
      finder.mixedSearch(query, { pageSize }),
    );
    const mapped = mapMixedSearchResult(result, limit, path.sep);
    return { ...mapped, truncated: incompleteBeforeQuery || mapped.truncated };
  });

  const searchContents: WorkspaceSearchIndex["Service"]["searchContents"] = Effect.fn(
    "WorkspaceSearchIndex.searchContents",
  )(function* (input) {
    const wordRegex =
      input.wholeWord && input.useRegex ? simplifyWholeWordRegex(input.query) : undefined;
    if (wordRegex === "") return { matches: [], truncated: false };
    // fff reads glob and path syntax out of a query even in regex mode, so only a bare word qualifies.
    const wholeWordPrefilter = buildWholeWordPrefilter(input);
    let { searchQuery, regexMode } = wholeWordPrefilter
      ? { searchQuery: wholeWordPrefilter.pattern, regexMode: true }
      : buildContentSearchQuery(wordRegex === undefined ? input : { ...input, query: wordRegex });
    const deadline = performance.now() + CONTENT_SEARCH_TIME_BUDGET_MS;
    // Wrapping makes some invalid regexes valid (`a)|(b`), so fff compiles the regex as typed first.
    // It reports an invalid one whenever it returns lines for it.
    let wordQuery =
      regexMode && input.wholeWord && !wholeWordPrefilter
        ? buildWholeWordRegexPrefilter(searchQuery)
        : undefined;
    if (wordQuery !== undefined) {
      const typed = yield* runSearch(input.query, input.limit, "grep", () =>
        finder.grep(searchQuery, {
          mode: "regex",
          smartCase: false,
          maxMatchesPerFile: 1,
          pageSize: 1,
          timeBudgetMs: CONTENT_SEARCH_TIME_BUDGET_MS,
        }),
      );
      if (typed.regexFallbackError !== undefined) wordQuery = undefined;
      else if (typed.items.length === 0 && typed.nextCursor === null) {
        return { matches: [], truncated: false };
      }
    }
    // Grep cursors advance by file, so whole-word post-filtering needs enough
    // raw candidates from the current file before moving to the next one.
    const rawPageSize = input.wholeWord
      ? Math.max(input.limit, CONTENT_SEARCH_MAX_MATCHES_PER_FILE)
      : input.limit;
    const matches: Array<ProjectSearchContentsResult["matches"][number]> = [];
    const matchesPerFile = new Map<string, number>();
    let fileCapped = false;
    let nextCursor: GrepCursor | null = null;
    let regexFallbackError: string | undefined;
    let retryLiterally = false;

    do {
      const remainingTimeBudgetMs = Math.max(1, Math.ceil(deadline - performance.now()));
      const pageCursor = nextCursor;
      const result = yield* runSearch(input.query, input.limit, "grep", () =>
        finder.grep(wordQuery ?? searchQuery, {
          mode: regexMode ? "regex" : "plain",
          smartCase: !input.caseSensitive && !regexMode,
          // A single dense file must not consume the whole result page.
          maxMatchesPerFile: Math.min(CONTENT_SEARCH_MAX_MATCHES_PER_FILE, rawPageSize) + 1,
          pageSize: rawPageSize,
          cursor: nextCursor,
          timeBudgetMs: remainingTimeBudgetMs,
        }),
      );
      // fff searches an invalid pattern as a literal, which would keep the `(?i)` prefix.
      retryLiterally = regexMode && !input.caseSensitive && result.regexFallbackError !== undefined;
      if (retryLiterally) {
        regexFallbackError = result.regexFallbackError;
        ({ searchQuery, regexMode } = buildContentSearchQuery({ ...input, useRegex: false }));
        wordQuery = undefined;
        continue;
      }

      const rawLineMatches = wholeWordPrefilter
        ? []
        : result.items.filter(
            (match) => match.matchRanges.length > 0 && match.lineContent.includes("\uFFFD"),
          );
      const rawLines =
        rawLineMatches.length > 0
          ? yield* readRawLinesForMatches(cwd, path, rawLineMatches)
          : undefined;

      const itemRanges = result.items.map((match) =>
        (wholeWordPrefilter
          ? findWordRanges(match.lineContent, wholeWordPrefilter.word)
          : mapContentMatchRanges(match.lineContent, match.matchRanges, rawLines?.get(match))
        ).filter((range) => !input.wholeWord || isWholeWordRange(match.lineContent, range)),
      );
      if (input.wholeWord) {
        const edgeMatches = new Map<GrepMatch, number>();
        for (const [index, match] of result.items.entries()) {
          const ranges = itemRanges[index];
          if (
            ranges !== undefined &&
            ranges.some((range) => range.end === match.lineContent.length) &&
            mayHaveMoreLineContent(match.lineContent)
          ) {
            edgeMatches.set(match, index);
          }
        }
        if (edgeMatches.size > 0) {
          // A UTF-8 character can straddle the cut. Read enough bytes to check it in full.
          const extendedLines = yield* readRawLinesForMatches(
            cwd,
            path,
            [...edgeMatches.keys()],
            FFF_LINE_PREVIEW_BYTES + 4,
          );
          for (const [match, index] of edgeMatches) {
            const line = extendedLines.get(match)?.toString("utf8");
            const ranges = itemRanges[index];
            if (ranges !== undefined) {
              itemRanges[index] = ranges.filter(
                (range) =>
                  range.end < match.lineContent.length ||
                  (line !== undefined && isWholeWordRange(line, range)),
              );
            }
          }
        }
      }
      // A hit past the preview has no range to check, so fff checks the whole line instead, over
      // the same page. A line it does not return again is dropped, as before.
      const confirmedLines = new Set<string>();
      if (
        input.wholeWord &&
        result.regexFallbackError === undefined &&
        result.items.some(
          (match, index) =>
            (itemRanges[index]?.length ?? 0) === 0 && mayHaveMoreLineContent(match.lineContent),
        )
      ) {
        // A plain query is checked as the same text, escaped, with the case rule plain search takes.
        const confirmationQuery =
          wholeWordPrefilter?.exact ??
          buildWholeWordRegex(
            regexMode
              ? searchQuery
              : `(?${input.caseSensitive ? "" : "i"}:${escapeRegExp(input.query)})`,
            wordRegex !== undefined,
          );
        const confirmation =
          confirmationQuery === searchQuery
            ? result
            : yield* runSearch(input.query, input.limit, "grep", () =>
                finder.grep(confirmationQuery, {
                  mode: "regex",
                  smartCase: false,
                  maxMatchesPerFile: Math.min(CONTENT_SEARCH_MAX_MATCHES_PER_FILE, rawPageSize) + 1,
                  pageSize: rawPageSize,
                  cursor: pageCursor,
                  timeBudgetMs: Math.max(1, Math.ceil(deadline - performance.now())),
                }),
              );
        if (confirmation.regexFallbackError === undefined) {
          for (const match of confirmation.items) {
            confirmedLines.add(`${match.relativePath}\0${match.lineNumber}`);
          }
        }
      }

      for (const [index, match] of result.items.entries()) {
        const matchRanges = itemRanges[index] ?? [];
        if (
          input.wholeWord &&
          matchRanges.length === 0 &&
          (!confirmedLines.has(`${match.relativePath}\0${match.lineNumber}`) ||
            (wordRegex === undefined && !mayHaveMoreLineContent(match.lineContent)))
        ) {
          continue;
        }
        const matchPath = toPosixPath(match.relativePath, path.sep);
        const fileMatches = matchesPerFile.get(matchPath) ?? 0;
        if (fileMatches >= CONTENT_SEARCH_MAX_MATCHES_PER_FILE) {
          fileCapped = true;
          continue;
        }
        matchesPerFile.set(matchPath, fileMatches + 1);
        matches.push({
          path: matchPath,
          lineNumber: match.lineNumber,
          lineContent: match.lineContent,
          matchRanges,
        });
      }
      nextCursor = result.nextCursor;
      regexFallbackError ??= result.regexFallbackError;
    } while (
      retryLiterally ||
      (matches.length < input.limit && nextCursor !== null && performance.now() < deadline)
    );

    return {
      matches: matches.slice(0, input.limit),
      truncated: matches.length > input.limit || fileCapped || nextCursor !== null,
      ...(regexFallbackError !== undefined ? { regexFallbackError } : {}),
    };
  });

  return WorkspaceSearchIndex.of({ list, refresh, search, searchContents });
});

export const WORKSPACE_SEARCH_INDEX_VARIANTS = ["paths", "content"] as const;
export type WorkspaceSearchIndexVariant = (typeof WORKSPACE_SEARCH_INDEX_VARIANTS)[number];

/**
 * Composite LayerMap key so the lightweight path index and the on-demand
 * content-search index of the same workspace are separate resources with
 * independent lifecycles. "\n" cannot appear in a filesystem path.
 */
export const workspaceSearchIndexKey = (cwd: string, variant: WorkspaceSearchIndexVariant) =>
  `${variant}\n${cwd}`;

function parseWorkspaceSearchIndexKey(key: string): {
  readonly cwd: string;
  readonly variant: WorkspaceSearchIndexVariant;
} {
  const separatorIndex = key.indexOf("\n");
  return {
    variant: key.slice(0, separatorIndex) as WorkspaceSearchIndexVariant,
    cwd: key.slice(separatorIndex + 1),
  };
}

/**
 * A layer factory is required because every index is scoped to a concrete
 * workspace root and variant. WorkspaceSearchIndexMap owns memoization and
 * idle cleanup; using a default cwd here would mix resources from different
 * workspaces.
 *
 * @public Service construction is part of the canonical Effect module API.
 */
export const layer = (key: string) => {
  const { cwd, variant } = parseWorkspaceSearchIndexKey(key);
  return Layer.effect(WorkspaceSearchIndex, make(cwd, variant));
};

export class WorkspaceSearchIndexMap extends LayerMap.Service<WorkspaceSearchIndexMap>()(
  "t3/workspace/WorkspaceSearchIndexMap",
  {
    lookup: layer,
    idleTimeToLive: WORKSPACE_INDEX_IDLE_TTL,
  },
) {}
