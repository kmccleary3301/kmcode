import { createPatch } from "diff";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { quoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import {
  buildReviewParsedDiff,
  type ReviewRenderableFile,
  type ReviewRenderableRow,
} from "../review/reviewModel";

type FileChangeItem = Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>;

export type ThreadFileChangeContentInput = Pick<
  FileChangeItem,
  "fileName" | "additions" | "deletions" | "diffStr" | "oldStr" | "newStr"
>;

export interface ThreadFileChangeSection {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly rows: ReadonlyArray<ReviewRenderableRow>;
  readonly lineCount: number;
}

export type ThreadFileChangeContent =
  | { readonly kind: "diff"; readonly sections: ReadonlyArray<ThreadFileChangeSection> }
  | { readonly kind: "output"; readonly text: string }
  | { readonly kind: "empty" };

function normalizedPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

function withFileHeader(path: string, body: string): string {
  const oldPath = quoteGitPatchPath(`a/${path}`);
  const newPath = quoteGitPatchPath(`b/${path}`);
  return `diff --git ${oldPath} ${newPath}\n--- ${oldPath}\n+++ ${newPath}\n${body}`;
}

/** Providers send a full git patch, a patch without its git line, or only the hunks. */
function gitPatch(path: string, diff: string): string | null {
  if (/^diff --git /m.test(diff)) return diff;
  const hunks = diff.search(/^@@ /m);
  return hunks < 0 ? null : withFileHeader(path, diff.slice(hunks));
}

function patchBetween(path: string, before: string, after: string): string | null {
  const patch = createPatch(path, before, after, "", "");
  const hunks = patch.indexOf("\n@@ ");
  return hunks < 0 ? null : withFileHeader(path, patch.slice(hunks + 1));
}

function parsePatch(patch: string | null, scope: string): ReadonlyArray<ReviewRenderableFile> {
  if (patch === null) return [];
  const parsed = buildReviewParsedDiff(patch, scope);
  return parsed.kind === "files" ? parsed.files : [];
}

export function buildThreadFileChangeContent(
  item: ThreadFileChangeContentInput,
): ThreadFileChangeContent {
  const scope = `thread-file-change:${item.fileName}`;
  const diff = item.diffStr?.trim() ? item.diffStr : null;
  let files = parsePatch(diff === null ? null : gitPatch(item.fileName, diff), scope);
  if (files.length === 0 && (item.oldStr !== undefined || item.newStr !== undefined)) {
    files = parsePatch(patchBetween(item.fileName, item.oldStr ?? "", item.newStr ?? ""), scope);
  }
  if (files.length > 0) {
    return {
      kind: "diff",
      sections: files.map((file) => ({
        // A patch can spell an absolute path its own way; the item's name is the one the row shows.
        path: files.length === 1 ? item.fileName : file.path,
        additions: file.additions,
        deletions: file.deletions,
        rows: file.rows,
        lineCount: file.rows.reduce((count, row) => count + (row.kind === "line" ? 1 : 0), 0),
      })),
    };
  }
  return diff === null ? { kind: "empty" } : { kind: "output", text: diff.trim() };
}

export function hasThreadFileChangeContent(item: ThreadFileChangeContentInput): boolean {
  return Boolean(item.diffStr?.trim() || item.oldStr || item.newStr);
}

/** The part of a turn's patch that changed `fileName`, which may be absolute where Git's is not. */
export function turnPatchForFile(patch: string, fileName: string): string | null {
  const name = normalizedPath(fileName);
  let match: { readonly path: string; readonly section: string } | null = null;
  for (const section of patch.split(/^(?=diff --git )/m)) {
    const header =
      /^\+\+\+ "?b\/(.+?)"?\t?$/m.exec(section) ?? /^--- "?a\/(.+?)"?\t?$/m.exec(section);
    const path = header?.[1];
    if (path === undefined || (name !== path && !name.endsWith(`/${path}`))) continue;
    if (match === null || path.length > match.path.length) match = { path, section };
  }
  return match === null ? null : match.section.replace(/\n\n\[truncated\]\s*$/, "\n");
}

const countedChanges = new WeakMap<
  ThreadFileChangeContentInput,
  { readonly additions: number; readonly deletions: number }
>();

/** Most providers send no counts, so they are read off the patch, once per item. */
export function threadFileChangeCounts(item: ThreadFileChangeContentInput) {
  if (item.additions !== undefined || item.deletions !== undefined) {
    return { additions: item.additions ?? 0, deletions: item.deletions ?? 0 };
  }
  let counts = countedChanges.get(item);
  if (counts === undefined) {
    let additions = 0;
    let deletions = 0;
    if (item.diffStr) {
      let inHunk = false;
      for (const line of item.diffStr.split("\n")) {
        if (line.startsWith("@@ ")) inHunk = true;
        else if (line.startsWith("diff --git ")) inHunk = false;
        else if (inHunk && line.startsWith("+")) additions += 1;
        else if (inHunk && line.startsWith("-")) deletions += 1;
      }
    } else if (item.newStr !== undefined && item.oldStr === undefined) {
      additions = item.newStr.replace(/\n$/, "").split("\n").length;
    }
    counts = { additions, deletions };
    countedChanges.set(item, counts);
  }
  return counts;
}

export function fileBaseName(path: string): string {
  return normalizedPath(path).split("/").findLast(Boolean) ?? path;
}

/** The nearest folder of each path, with as many parents as it takes to tell same-named files apart. */
export function distinctFileFolderLabels(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  const files = paths.map((path) => {
    const parts = normalizedPath(path).split("/").filter(Boolean);
    return { path: parts.join("/"), name: parts.at(-1) ?? path, folders: parts.slice(0, -1) };
  });
  return files.map((file) => {
    const twins = files.filter((other) => other.name === file.name && other.path !== file.path);
    for (let count = 1; count < file.folders.length; count += 1) {
      const label = file.folders.slice(-count).join("/");
      if (twins.every((twin) => twin.folders.slice(-count).join("/") !== label)) return label;
    }
    return file.folders.join("/");
  });
}

export type ThreadDiffBlock =
  | { readonly kind: "gap"; readonly id: string }
  | {
      readonly kind: "lines";
      readonly id: string;
      readonly change: "context" | "add" | "delete";
      readonly numbers: ReadonlyArray<string>;
      readonly numberWidth: number;
      readonly text: string;
    };

// One minified line can be longer than the rest of the file; laying it out would stall the screen.
const MAX_LINE_LENGTH = 400;

/** Joins neighbouring lines of one kind, and marks where unchanged code was left out. */
export function threadDiffBlocks(
  rows: ReadonlyArray<ReviewRenderableRow>,
  limit: number,
): ReadonlyArray<ThreadDiffBlock> {
  const blocks: ThreadDiffBlock[] = [];
  let numbers: string[] = [];
  let lines: string[] = [];
  let change: "context" | "add" | "delete" = "context";
  let count = 0;
  let gap = false;
  const flush = () => {
    if (lines.length === 0) return;
    blocks.push({
      kind: "lines",
      id: `lines:${blocks.length}`,
      change,
      numbers,
      numberWidth: numbers.at(-1)?.length ?? 0,
      text: lines.join("\n"),
    });
    numbers = [];
    lines = [];
  };
  for (const row of rows) {
    if (count >= limit) break;
    if (row.kind === "hunk") {
      flush();
      gap = blocks.length > 0;
      continue;
    }
    if (row.kind !== "line") continue;
    if (row.change !== change) flush();
    if (gap) {
      blocks.push({ kind: "gap", id: `gap:${blocks.length}` });
      gap = false;
    }
    change = row.change;
    numbers.push(String(row.newLineNumber ?? row.oldLineNumber ?? ""));
    // An empty line still needs a glyph, or Android drops its height at the end of the block.
    lines.push(
      row.content.length > MAX_LINE_LENGTH
        ? `${row.content.slice(0, MAX_LINE_LENGTH)}…`
        : row.content || " ",
    );
    count += 1;
  }
  flush();
  return blocks;
}
