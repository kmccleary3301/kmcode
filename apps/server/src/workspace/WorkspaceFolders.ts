import {
  PROJECT_TRACKED_FOLDERS_MAX,
  T3_PROJECT_FILE_NAME,
  type ProjectTrackedFolder,
} from "@t3tools/contracts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const nameGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// What `ProjectTrackedFolder.name` allows.
const FOLDER_NAME_MAX = 128;

const splitsSurrogatePair = (text: string, index: number): boolean => {
  if (index <= 0 || index >= text.length) return false;
  const previous = text.charCodeAt(index - 1);
  const next = text.charCodeAt(index);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
};

const boundedName = (name: string) => {
  const trimmed = name.trim();
  if (trimmed.length <= FOLDER_NAME_MAX) return trimmed;
  // Cut between grapheme clusters so a flag, joined emoji, or combining mark is never split.
  let end = 0;
  for (const { segment } of nameGraphemes.segment(trimmed)) {
    if (end + segment.length > FOLDER_NAME_MAX) break;
    end += segment.length;
  }
  if (end === 0) {
    // A single cluster past the limit (possible on NTFS) still needs a non-empty bounded name.
    end = splitsSurrogatePair(trimmed, FOLDER_NAME_MAX) ? FOLDER_NAME_MAX - 1 : FOLDER_NAME_MAX;
  }
  return trimmed.slice(0, end).trimEnd();
};

const folderName = (folderPath: string, path: Path.Path) => {
  const name = path.basename(folderPath).trim();
  return boundedName(name || folderPath);
};

/** Discovers a project-root repository and repositories one or two folders below it. */
export const discoverFolders = Effect.fn("WorkspaceFolders.discoverFolders")(function* (
  workspaceRoot: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isGitRepository = (folderPath: string) =>
    fileSystem.stat(path.join(folderPath, ".git")).pipe(
      Effect.flatMap((info) => {
        if (info.type === "Directory") return Effect.succeed(true);
        if (info.type !== "File") return Effect.succeed(false);
        return fileSystem
          .readFileString(path.join(folderPath, ".git"))
          .pipe(Effect.map((contents) => /(?:^|[\\/])\.git[\\/]+modules[\\/]/i.test(contents)));
      }),
      Effect.orElseSucceed(() => false),
    );
  const isWorkspaceRootRepository = (folderPath: string) =>
    fileSystem.stat(path.join(folderPath, ".git")).pipe(
      Effect.flatMap((info) => {
        if (info.type === "Directory") return Effect.succeed(true);
        if (info.type !== "File") return Effect.succeed(false);
        return fileSystem
          .readFileString(path.join(folderPath, ".git"))
          .pipe(Effect.map((contents) => /^\s*gitdir:\s*\S.*$/m.test(contents)));
      }),
      Effect.orElseSucceed(() => false),
    );
  const directories = (folderPath: string) =>
    fileSystem.readDirectory(folderPath).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.map((names) =>
        names
          .filter((name) => !name.startsWith(".") && name !== "node_modules")
          .toSorted()
          .map((name) => path.join(folderPath, name)),
      ),
    );
  const isDirectory = (folderPath: string) =>
    fileSystem.stat(folderPath).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
  // Only a regular file is read: a FIFO with no writer would block the scan forever.
  const projectFile = yield* fileSystem.stat(path.join(workspaceRoot, T3_PROJECT_FILE_NAME)).pipe(
    Effect.filterOrFail((info) => info.type === "File"),
    Effect.flatMap(() => fileSystem.readFileString(path.join(workspaceRoot, T3_PROJECT_FILE_NAME))),
    Effect.orElseSucceed(() => null),
  );
  const ignoredPaths = new Set(
    (projectFile === null ? [] : (parseT3ProjectFile(projectFile)?.ignoreRepositories ?? [])).map(
      (relativePath) => path.resolve(workspaceRoot, relativePath),
    ),
  );

  const discovered: Array<ProjectTrackedFolder> = [];
  const add = (folderPath: string) => {
    if (
      !ignoredPaths.has(path.resolve(folderPath)) &&
      discovered.length < PROJECT_TRACKED_FOLDERS_MAX
    ) {
      discovered.push({ path: folderPath, name: folderName(folderPath, path), discovered: true });
    }
  };

  if (yield* isWorkspaceRootRepository(workspaceRoot)) add(workspaceRoot);
  for (const firstLevel of yield* directories(workspaceRoot)) {
    if (!(yield* isDirectory(firstLevel))) continue;
    if (yield* isGitRepository(firstLevel)) {
      add(firstLevel);
      continue;
    }
    for (const secondLevel of yield* directories(firstLevel)) {
      if ((yield* isDirectory(secondLevel)) && (yield* isGitRepository(secondLevel)))
        add(secondLevel);
    }
  }

  return discovered;
});

/** Keeps server-discovered folders authoritative and preserves only unique user-added paths. */
export const mergeProjectFolders = (
  discovered: ReadonlyArray<ProjectTrackedFolder>,
  tracked: ReadonlyArray<ProjectTrackedFolder>,
): ReadonlyArray<ProjectTrackedFolder> => {
  const byPath = new Map<string, ProjectTrackedFolder>();
  for (const folder of discovered) byPath.set(folder.path, { ...folder, discovered: true });
  for (const folder of tracked) {
    if (!folder.discovered && !byPath.has(folder.path)) byPath.set(folder.path, folder);
  }
  return [...byPath.values()].slice(0, PROJECT_TRACKED_FOLDERS_MAX);
};

/** Merges live-discovered repositories with user-added tracked folders for a project. */
export const projectFolders = Effect.fn("WorkspaceFolders.projectFolders")(function* (project: {
  readonly workspaceRoot: string;
  readonly trackedFolders?: ReadonlyArray<ProjectTrackedFolder>;
}): Effect.fn.Return<
  ReadonlyArray<ProjectTrackedFolder>,
  never,
  FileSystem.FileSystem | Path.Path
> {
  return mergeProjectFolders(
    yield* discoverFolders(project.workspaceRoot),
    project.trackedFolders ?? [],
  );
});

/** Server-held entries that may be sent back as a complete list from Settings. */
export const addedFolders = (folders: ReadonlyArray<ProjectTrackedFolder>) =>
  folders.filter((folder) => !folder.discovered).map(({ path, name }) => ({ path, name }));

const GIT_CONFIG_ESCAPES: Record<string, string> = { n: "\n", t: "\t", b: "\b" };
const GIT_CONFIG_SECTION = /^\s*\[((?:"(?:\\.|[^"\\])*"|[^\]"])*)\]/s;
const GIT_SUBMODULE_SECTION = /^submodule(?:\.([a-z0-9.-]*))?(?:\s+"((?:\\.|[^"\\])*)")?$/is;

/** Submodule paths a `.gitmodules` file declares, relative to its folder with `/` separators. */
export const parseGitmodulesPaths = (text: string): ReadonlyArray<string> => {
  const lines = text.split(/\r?\n/);
  const paths = new Map<string, string>();
  let submoduleName: string | undefined;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    let rest = lines[lineIndex] ?? "";
    let header = GIT_CONFIG_SECTION.exec(rest);
    while (header !== null) {
      const [, dottedName, quotedName] = GIT_SUBMODULE_SECTION.exec(header[1] ?? "") ?? [];
      const dotted = dottedName?.toLowerCase();
      const quoted = quotedName?.replace(/\\(.)/gs, "$1");
      submoduleName =
        dotted !== undefined && quoted !== undefined ? `${dotted}.${quoted}` : (dotted ?? quoted);
      rest = rest.slice(header[0].length);
      header = GIT_CONFIG_SECTION.exec(rest);
    }
    const entry = /^\s*([a-z][a-z0-9-]*)\s*=(.*)$/is.exec(rest);
    if (entry === null) continue;
    let raw = entry[2] ?? "";
    let value = "";
    let blank = "";
    let quoted = false;
    for (let index = 0; index < raw.length; index++) {
      const char = raw[index] ?? "";
      if (!quoted && " \t\r".includes(char)) {
        if (value !== "") blank += char;
        continue;
      }
      if (!quoted && (char === "#" || char === ";")) break;
      value += blank;
      blank = "";
      if (char === '"') quoted = !quoted;
      else if (char !== "\\") value += char;
      else if (index === raw.length - 1) raw += lines[++lineIndex] ?? "";
      else {
        const next = raw[++index] ?? "";
        value += GIT_CONFIG_ESCAPES[next] ?? next;
      }
    }
    if (submoduleName !== undefined && entry[1]?.toLowerCase() === "path") {
      paths.set(submoduleName, value.replace(/\/+$/, ""));
    }
  }
  return [...paths.values()].filter((path) => path !== "");
};
