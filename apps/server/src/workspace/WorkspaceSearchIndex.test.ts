import {
  FileFinder,
  type FileItem,
  type GrepCursor,
  type GrepOptions,
  type GrepResult,
} from "@ff-labs/fff-node";
import { afterEach, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

import * as WorkspaceSearchIndex from "./WorkspaceSearchIndex.ts";

afterEach(() => {
  vi.restoreAllMocks();
});
const makeWorkspaceSearchIndex = (
  cwd: string,
  variant?: Parameters<typeof WorkspaceSearchIndex.make>[1],
) => WorkspaceSearchIndex.make(cwd, variant).pipe(Effect.provide(NodeServices.layer));

function fileItem(relativePath: string): FileItem {
  return {
    relativePath,
    fileName: relativePath.slice(relativePath.lastIndexOf("/") + 1),
    size: 1,
    modified: 0,
    accessFrecencyScore: 0,
    modificationFrecencyScore: 0,
    totalFrecencyScore: 0,
    gitStatus: "clean",
  };
}

it.effect("filters image searches before applying the result limit", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const items = [
        ...Array.from({ length: 200 }, (_, index) => fileItem(`src/file-${index}.ts`)),
        fileItem("public/icon.svg"),
      ];
      const fileSearch = vi.fn(() => ({
        ok: true as const,
        value: {
          items,
          scores: [],
          totalMatched: items.length,
          totalFiles: items.length,
        },
      }));
      const finder = {
        destroy: vi.fn(),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
        fileSearch,
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* makeWorkspaceSearchIndex("/workspace/project");
      const resultWithoutKind = yield* searchIndex.search("", 200, undefined, true);
      const resultWithDirectoryKind = yield* searchIndex.search("", 200, "directory", true);

      expect(resultWithoutKind.entries).toEqual([{ kind: "file", path: "public/icon.svg" }]);
      expect(resultWithDirectoryKind.entries).toEqual([{ kind: "file", path: "public/icon.svg" }]);
      expect(fileSearch).toHaveBeenCalledTimes(2);
      expect(fileSearch).toHaveBeenCalledWith("", { pageSize: 25_002 });
    }),
  ),
);

it.effect("preserves unexpected FileFinder creation failures", () =>
  Effect.gen(function* () {
    const cause = new Error("native initialization failed");
    vi.spyOn(FileFinder, "create").mockImplementationOnce(() => {
      throw cause;
    });

    const error = yield* Effect.flip(Effect.scoped(makeWorkspaceSearchIndex("/workspace/project")));

    expect(error).toMatchObject({
      _tag: "WorkspaceSearchIndexCreateFailed",
      cwd: "/workspace/project",
      reason: "FileFinder.create threw unexpectedly.",
      cause,
    });
  }),
);

it.effect("keeps returned FileFinder creation diagnostics out of the cause chain", () =>
  Effect.gen(function* () {
    vi.spyOn(FileFinder, "create").mockReturnValueOnce({
      ok: false,
      error: "native index rejected the directory",
    });

    const error = yield* Effect.flip(Effect.scoped(makeWorkspaceSearchIndex("/workspace/project")));

    expect(error).toMatchObject({
      _tag: "WorkspaceSearchIndexCreateFailed",
      cwd: "/workspace/project",
      reason: "native index rejected the directory",
    });
    expect(error.cause).toBeUndefined();
  }),
);

it.effect("waits for the full content index warmup before returning", () =>
  Effect.gen(function* () {
    const waitForIndexReady = vi.fn(async () => ({ ok: true as const, value: true }));
    const finder = {
      destroy: vi.fn(),
      waitForIndexReady,
    } as unknown as FileFinder;
    vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

    yield* Effect.scoped(makeWorkspaceSearchIndex("/workspace/project", "content"));

    expect(waitForIndexReady).toHaveBeenCalledWith(15_000);
  }),
);

it.effect("preserves a full-index warmup timeout as a structured error", () =>
  Effect.gen(function* () {
    const finder = {
      destroy: vi.fn(),
      waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: false })),
    } as unknown as FileFinder;
    vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

    const error = yield* Effect.flip(
      Effect.scoped(makeWorkspaceSearchIndex("/workspace/project", "content")),
    );

    expect(error).toMatchObject({
      _tag: "WorkspaceSearchIndexScanTimedOut",
      cwd: "/workspace/project",
      timeout: "15 seconds",
    });
  }),
);

it.effect("returns partial path results when the initial scan times out", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const mixedSearch = vi.fn(() => ({
        ok: true as const,
        value: {
          items: [
            {
              type: "directory" as const,
              item: { relativePath: "src", fileName: "src", fileCount: 1 },
            },
            { type: "file" as const, item: fileItem("src/index.ts") },
          ],
          scores: [],
          totalMatched: 2,
          totalFiles: 1,
        },
      }));
      let scanning = true;
      const finder = {
        destroy: vi.fn(),
        isScanning: vi.fn(() => scanning),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: false })),
        mixedSearch,
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* makeWorkspaceSearchIndex("/workspace/project", "paths");
      const list = yield* searchIndex.list();
      const search = yield* searchIndex.search("src", 10);
      scanning = true;
      mixedSearch.mockImplementationOnce(() => {
        scanning = false;
        return {
          ok: true as const,
          value: {
            items: [
              {
                type: "directory" as const,
                item: { relativePath: "src", fileName: "src", fileCount: 1 },
              },
              { type: "file" as const, item: fileItem("src/index.ts") },
            ],
            scores: [],
            totalMatched: 2,
            totalFiles: 1,
          },
        };
      });
      const searchCompletingDuringQuery = yield* searchIndex.search("src", 10);
      scanning = false;
      const completedSearch = yield* searchIndex.search("src", 10);

      expect(list).toEqual({
        entries: [
          { kind: "directory", path: "src" },
          { kind: "file", path: "src/index.ts" },
        ],
        truncated: true,
      });
      expect(search.truncated).toBe(true);
      expect(searchCompletingDuringQuery.truncated).toBe(true);
      expect(completedSearch.truncated).toBe(false);
      expect(mixedSearch).toHaveBeenCalledTimes(4);
    }),
  ),
);

it.effect("preserves FileFinder destroy failures as structured defects", () =>
  Effect.gen(function* () {
    const cause = new Error("native destroy failed");
    const finder = {
      destroy: vi.fn(() => {
        throw cause;
      }),
      waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
    } as unknown as FileFinder;
    vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

    const exit = yield* Effect.scoped(makeWorkspaceSearchIndex("/workspace/project")).pipe(
      Effect.exit,
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.hasDies(exit.cause)).toBe(true);
      const error = Cause.squash(exit.cause);
      expect(error).toBeInstanceOf(WorkspaceSearchIndex.WorkspaceSearchIndexDestroyFailed);
      expect(error).toMatchObject({
        _tag: "WorkspaceSearchIndexDestroyFailed",
        cwd: "/workspace/project",
        cause,
      });
    }
  }),
);

it.effect("preserves search and refresh failures with operation context", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const searchCause = new Error("native search failed");
      const refreshCause = new Error("native scan failed");
      const contentSearchCause = new Error("native grep failed");
      const finder = {
        destroy: vi.fn(),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
        mixedSearch: vi.fn(() => {
          throw searchCause;
        }),
        grep: vi.fn(() => {
          throw contentSearchCause;
        }),
        scanFiles: vi.fn(() => {
          throw refreshCause;
        }),
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* makeWorkspaceSearchIndex("/workspace/project");
      const query = "authorization: Bearer secret-token";
      const searchError = yield* Effect.flip(searchIndex.search(query, 3));
      const contentSearchError = yield* Effect.flip(
        searchIndex.searchContents({
          query,
          limit: 3,
          caseSensitive: false,
          wholeWord: false,
          useRegex: false,
        }),
      );
      const refreshError = yield* Effect.flip(searchIndex.refresh());

      expect(searchError).toMatchObject({
        _tag: "WorkspaceSearchIndexSearchFailed",
        cwd: "/workspace/project",
        queryLength: query.length,
        pageSize: 4,
        reason: "FileFinder.mixedSearch threw unexpectedly.",
        cause: searchCause,
      });
      expect(searchError).not.toHaveProperty("query");
      expect(searchError.message).not.toMatch(/Bearer|secret-token/);
      expect(contentSearchError).toMatchObject({
        _tag: "WorkspaceSearchIndexSearchFailed",
        cwd: "/workspace/project",
        queryLength: query.length,
        pageSize: 3,
        reason: "FileFinder.grep threw unexpectedly.",
        cause: contentSearchCause,
      });
      expect(contentSearchError).not.toHaveProperty("query");
      expect(contentSearchError.message).not.toMatch(/Bearer|secret-token/);
      expect(refreshError).toMatchObject({
        _tag: "WorkspaceSearchIndexRefreshFailed",
        cwd: "/workspace/project",
        reason: "FileFinder.scanFiles threw unexpectedly.",
        cause: refreshCause,
      });
    }),
  ),
);

it.effect("keeps returned search diagnostics out of the cause chain", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const finder = {
        destroy: vi.fn(),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
        mixedSearch: vi.fn(() => ({ ok: false, error: "native query rejected" })),
        scanFiles: vi.fn(() => ({ ok: false, error: "native refresh rejected" })),
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* makeWorkspaceSearchIndex("/workspace/project");
      const query = "authorization: Bearer secret-token";
      const searchError = yield* Effect.flip(searchIndex.search(query, 3));
      const refreshError = yield* Effect.flip(searchIndex.refresh());

      expect(searchError).toMatchObject({
        _tag: "WorkspaceSearchIndexSearchFailed",
        cwd: "/workspace/project",
        queryLength: query.length,
        pageSize: 4,
        reason: "native query rejected",
      });
      expect(searchError).not.toHaveProperty("query");
      expect(searchError.message).not.toMatch(/Bearer|secret-token/);
      expect(searchError.cause).toBeUndefined();
      expect(refreshError).toMatchObject({
        _tag: "WorkspaceSearchIndexRefreshFailed",
        cwd: "/workspace/project",
        reason: "native refresh rejected",
      });
      expect(refreshError.cause).toBeUndefined();
    }),
  ),
);

it.effect("continues whole-word searches after a filtered grep page", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const nextCursor = {
        __brand: "GrepCursor",
        _offset: 1,
      } as GrepCursor;
      const grepResult = (
        lineContent: string,
        matchRanges: Array<[number, number]>,
        cursor: GrepCursor | null,
      ): GrepResult => ({
        items: [
          {
            relativePath: "src/words.ts",
            fileName: "words.ts",
            gitStatus: "unmodified",
            size: lineContent.length,
            modified: 0,
            isBinary: false,
            totalFrecencyScore: 0,
            accessFrecencyScore: 0,
            modificationFrecencyScore: 0,
            lineNumber: 1,
            col: 0,
            byteOffset: 0,
            lineContent,
            matchRanges,
          },
        ],
        totalMatched: 1,
        totalFilesSearched: 1,
        totalFiles: 1,
        filteredFileCount: 1,
        nextCursor: cursor,
      });
      const grep = vi.fn((_query: string, options?: GrepOptions) =>
        options?.cursor
          ? { ok: true as const, value: grepResult("needle", [[0, 6]], null) }
          : {
              ok: true as const,
              value: grepResult("needleSuffix", [[0, 6]], nextCursor),
            },
      );
      const finder = {
        destroy: vi.fn(),
        waitForIndexReady: vi.fn(async () => ({ ok: true as const, value: true })),
        grep,
      } as unknown as FileFinder;
      vi.spyOn(FileFinder, "create").mockReturnValueOnce({ ok: true, value: finder });

      const searchIndex = yield* makeWorkspaceSearchIndex("/workspace/project", "content");
      const result = yield* searchIndex.searchContents({
        query: "needle",
        limit: 1,
        caseSensitive: true,
        wholeWord: true,
        useRegex: false,
      });

      expect(result).toEqual({
        matches: [
          {
            path: "src/words.ts",
            lineNumber: 1,
            lineContent: "needle",
            matchRanges: [{ start: 0, end: 6 }],
          },
        ],
        truncated: false,
      });
      expect(grep).toHaveBeenCalledTimes(2);
      expect(grep.mock.calls[1]?.[1]?.cursor).toBe(nextCursor);
    }),
  ),
);

it.live("content search reports a file past the per-file match cap as truncated", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-content-file-cap-" });
    yield* fileSystem.writeFileString(path.join(cwd, "dense.ts"), "overcap\n".repeat(150));
    yield* fileSystem.writeFileString(path.join(cwd, "exact.ts"), "exactcap\n".repeat(100));
    yield* fileSystem.writeFileString(
      path.join(cwd, "whole.ts"),
      `${"wordcap\n".repeat(100)}${"wordcapExtra\n".repeat(20)}`,
    );
    yield* fileSystem.writeFileString(path.join(cwd, "other.ts"), "overcap\nexactcap\n");

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (query: string, wholeWordRegex = false) =>
      searchIndex.searchContents({
        query,
        limit: 500,
        caseSensitive: true,
        wholeWord: wholeWordRegex,
        useRegex: wholeWordRegex,
      });

    const over = yield* search("overcap");
    expect(over.matches.filter((match) => match.path === "dense.ts")).toHaveLength(100);
    expect(over.matches).toHaveLength(101);
    expect(over.truncated).toBe(true);

    const exact = yield* search("exactcap");
    expect(exact.matches).toHaveLength(101);
    expect(exact.truncated).toBe(false);

    const whole = yield* search("wordcap", true);
    expect(whole.matches).toHaveLength(100);
    expect(whole.truncated).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("maps fff content match ranges on non-UTF-8 lines", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-non-utf8-" });
    yield* fileSystem.writeFile(
      path.join(cwd, "latin1.ts"),
      Buffer.concat([
        Buffer.from("caf"),
        Buffer.of(0xe9),
        Buffer.from(" needle\r\ncaf"),
        Buffer.of(0xe9, 0xe9),
        Buffer.from(" needle needle\r\n"),
      ]),
    );

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (options: { wholeWord: boolean; useRegex: boolean }) =>
      searchIndex
        .searchContents({ query: "needle", limit: 10, caseSensitive: true, ...options })
        .pipe(
          Effect.map((result) =>
            result.matches.map((match) => [match.lineNumber, match.matchRanges]),
          ),
        );
    const expected = [
      [1, [{ start: 5, end: 11 }]],
      [
        2,
        [
          { start: 6, end: 12 },
          { start: 13, end: 19 },
        ],
      ],
    ];
    expect(yield* search({ wholeWord: false, useRegex: false })).toEqual(expected);
    expect(yield* search({ wholeWord: true, useRegex: true })).toEqual(expected);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "finds indexed whole-word hits past the line preview and rejects edge false positives",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-long-line-" });
      yield* fileSystem.writeFileString(
        path.join(cwd, "long.ts"),
        [
          `${" ".repeat(600)}needle`,
          `${" ".repeat(600)}needleSuffix`,
          // The preview is cut right after these hits, and inside the é.
          `${" ".repeat(505)}needle\u00e9`,
          `${" ".repeat(506)}needle ${"x".repeat(100)}`,
          // Rust's `\b` takes `²` for a boundary; the JS word check does not.
          `${" ".repeat(600)}needle²`,
          "needleé x",
        ].join("\n"),
      );

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const search = (options: { query?: string; wholeWord: boolean; useRegex: boolean }) =>
        searchIndex
          .searchContents({ query: "needle", limit: 10, caseSensitive: true, ...options })
          .pipe(Effect.map((result) => result.matches.map((match) => match.lineNumber)));

      expect(yield* search({ wholeWord: false, useRegex: false })).toEqual([1, 2, 3, 4, 5, 6]);
      expect(yield* search({ wholeWord: true, useRegex: false })).toEqual([1, 4]);
      expect(yield* search({ wholeWord: true, useRegex: true })).toEqual([1, 4]);
      // An empty alternative matches beside any space, which must not confirm a long line.
      expect(yield* search({ query: "needle|^", wholeWord: true, useRegex: true })).toEqual([1, 4]);
      expect(yield* search({ query: "ne+dle", wholeWord: true, useRegex: true })).toEqual([1, 4]);
      // The shorter alternative must not hide the whole word that starts with it.
      const alternatives = yield* searchIndex.searchContents({
        query: "needle|needleé",
        limit: 10,
        caseSensitive: true,
        wholeWord: true,
        useRegex: true,
      });
      expect(alternatives.matches.map((match) => [match.lineNumber, match.matchRanges])).toEqual([
        [1, []],
        [3, []],
        [4, [{ start: 506, end: 512 }]],
        [6, [{ start: 0, end: 7 }]],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("finds plain whole-word phrase hits past the line preview", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-long-phrase-" });
    yield* fileSystem.writeFileString(
      path.join(cwd, "long.ts"),
      `${" ".repeat(600)}user.id\n${" ".repeat(600)}user.idle\n${" ".repeat(600)}User.Id here\n`,
    );

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (options: { wholeWord: boolean; caseSensitive: boolean }) =>
      searchIndex
        .searchContents({ query: "user.id", limit: 10, useRegex: false, ...options })
        .pipe(Effect.map((result) => result.matches.map((match) => match.lineNumber)));

    expect(yield* search({ wholeWord: false, caseSensitive: true })).toEqual([1, 2]);
    expect(yield* search({ wholeWord: true, caseSensitive: true })).toEqual([1]);
    expect(yield* search({ wholeWord: true, caseSensitive: false })).toEqual([1, 3]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("finds non-ASCII capitals as typed with match case off", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-capitals-" });
    yield* fileSystem.writeFileString(
      path.join(cwd, "notes.md"),
      "Über alles\nÜBER\nCafé au lait\nη οδος εδω\n",
    );
    yield* fileSystem.writeFileString(
      path.join(cwd, "words.md"),
      `${"Überall\n".repeat(150)}Über\n`,
    );

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const search = (query: string, wholeWord = false) =>
      searchIndex
        .searchContents({ query, limit: 10, caseSensitive: false, wholeWord, useRegex: false })
        .pipe(
          Effect.map((result) =>
            result.matches
              .filter((match) => wholeWord || match.path === "notes.md")
              .map(({ path, lineNumber, matchRanges }) => [path, lineNumber, matchRanges]),
          ),
        );

    const ueber = [
      ["notes.md", 1, [{ start: 0, end: 4 }]],
      ["notes.md", 2, [{ start: 0, end: 4 }]],
    ];
    expect(yield* search("Über")).toEqual(ueber);
    expect(yield* search("ÜBER")).toEqual(ueber);
    // A lowered capital still finds the lowercase letter, final sigma included, as before.
    expect(yield* search("CAFÉ")).toEqual([["notes.md", 3, [{ start: 0, end: 4 }]]]);
    expect(yield* search("ΟΔΟΣ")).toEqual([["notes.md", 4, [{ start: 2, end: 6 }]]]);
    // A whole word is still found past 100 lines that hold it inside longer words.
    expect(yield* search("Über", true)).toEqual([
      ...ueber,
      ["words.md", 151, [{ start: 0, end: 4 }]],
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "whole-word regex search finds a word past 100 lines that hold it inside longer words",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-regex-cap-" });
      yield* fileSystem.writeFileString(
        path.join(cwd, "words.ts"),
        `${"getUserName\n".repeat(110)}getUser\n`,
      );

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const result = yield* searchIndex.searchContents({
        query: "get[U]ser",
        limit: 10,
        caseSensitive: true,
        wholeWord: true,
        useRegex: true,
      });
      expect(result.matches.map((match) => [match.lineNumber, match.matchRanges])).toEqual([
        [111, [{ start: 0, end: 7 }]],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
