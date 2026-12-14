import * as NodeOS from "node:os";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import {
  extractLatexInputs,
  extractLatexPackages,
  MAX_LATEX_MACROS,
  parseLatexMacros,
} from "@t3tools/shared/latexMacros";

const MAX_PREAMBLE_CHARS = 64 * 1024;
const MAX_TEX_FILE_BYTES = 1024 * 1024;
const MAX_PROJECT_TEX_FILES = 32;
const MAX_TEXMF_STYLE_FILES = 200;
const MAX_PROJECT_WALK_DEPTH = 2;
const MAX_TEXMF_WALK_DEPTH = 5;
const PROJECT_CACHE_TTL_MS = 15_000;
const TEXMF_INDEX_TTL_MS = 30_000;

const IGNORED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
]);

interface CachedMacros {
  readonly macros: Readonly<Record<string, string>>;
  readonly expiresAt: number;
}

interface CachedTexmfIndex {
  readonly byPackageName: ReadonlyMap<string, string>;
  readonly expiresAt: number;
}

export interface ResolveLatexMacrosOptions {
  readonly texmfRoots?: readonly string[];
  readonly now?: () => number;
  readonly bypassCache?: boolean;
}

const projectMacroCache = new Map<string, CachedMacros>();
let texmfIndexCache: CachedTexmfIndex | null = null;

export function clearLatexMacroCache(): void {
  projectMacroCache.clear();
  texmfIndexCache = null;
}

function getObjectProperty(value: unknown, property: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Object.getOwnPropertyDescriptor(value, property)?.value;
}

function isPermissionDeniedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const reason = getObjectProperty(error, "reason");
  const cause = getObjectProperty(error, "cause");
  const message = getObjectProperty(error, "message");
  if (getObjectProperty(reason, "_tag") === "PermissionDenied") return true;
  if (
    getObjectProperty(error, "code") === "EPERM" ||
    getObjectProperty(error, "code") === "EACCES"
  ) {
    return true;
  }
  if (
    typeof message === "string" &&
    /\b(?:EPERM|EACCES|operation not permitted|permission denied)\b/i.test(message)
  ) {
    return true;
  }
  return (
    isPermissionDeniedError(getObjectProperty(reason, "cause")) || isPermissionDeniedError(cause)
  );
}

function defaultTexmfRoots(pathService: Path.Path): string[] {
  const roots: string[] = [];
  const envTexmfHome = process.env.TEXMFHOME?.trim();
  if (envTexmfHome) {
    roots.push(envTexmfHome);
  }
  const home = NodeOS.homedir();
  if (home) {
    roots.push(pathService.join(home, "Library", "texmf"));
    roots.push(pathService.join(home, "texmf"));
  }
  return roots;
}

function isWithinRoot(pathService: Path.Path, candidatePath: string, rootPath: string): boolean {
  const relative = pathService.relative(rootPath, candidatePath);
  return relative === "" || (!relative.startsWith("..") && !pathService.isAbsolute(relative));
}

function mergeMacros(
  target: Record<string, string>,
  source: Readonly<Record<string, string>>,
): void {
  let count = Object.keys(target).length;
  for (const [key, value] of Object.entries(source)) {
    if (!(key in target)) {
      if (count >= MAX_LATEX_MACROS) return;
      count += 1;
    }
    target[key] = value;
  }
}

interface DiscoveredTexFile {
  readonly filePath: string;
  readonly ext: ".sty" | ".tex";
  readonly mtimeMs: number;
}

/**
 * Resolves KaTeX-compatible LaTeX macros from the user's local `texmf` packages
 * (such as `math.sty`) and `.tex`/`.sty` preambles in `cwd`.
 */
export function resolveProjectLatexMacros(
  cwd?: string,
  options?: ResolveLatexMacrosOptions,
): Effect.Effect<Readonly<Record<string, string>>, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;

    const now = options?.now ?? Date.now;
    const normalizedCwd = cwd?.trim() ? pathService.resolve(cwd.trim()) : "";
    const useCache = !options?.bypassCache && options?.texmfRoots === undefined;

    if (useCache) {
      const cached = projectMacroCache.get(normalizedCwd);
      if (cached !== undefined && cached.expiresAt > now()) {
        return cached.macros;
      }
    }

    const permissionDeniedPaths = new Set<string>();
    const recordPermissionDenied = (targetPath: string, operation: string) =>
      Effect.gen(function* () {
        if (permissionDeniedPaths.has(targetPath)) return;
        permissionDeniedPaths.add(targetPath);
        yield* Effect.logWarning(
          `LatexMacroResolver: permission denied during ${operation} for "${targetPath}" (macOS TCC / filesystem permissions may be blocking access).`,
        );
      });

    const safeRealPath = (targetPath: string) =>
      fileSystem
        .realPath(targetPath)
        .pipe(
          Effect.catch((error) =>
            isPermissionDeniedError(error)
              ? recordPermissionDenied(targetPath, "realPath").pipe(Effect.as<string | null>(null))
              : Effect.succeed<string | null>(null),
          ),
        );

    const safeStat = (targetPath: string) =>
      fileSystem
        .stat(targetPath)
        .pipe(
          Effect.catch((error) =>
            isPermissionDeniedError(error)
              ? recordPermissionDenied(targetPath, "stat").pipe(
                  Effect.as<FileSystem.File.Info | null>(null),
                )
              : Effect.succeed<FileSystem.File.Info | null>(null),
          ),
        );

    const safeReadDir = (dirPath: string) =>
      fileSystem
        .readDirectory(dirPath)
        .pipe(
          Effect.catch((error) =>
            isPermissionDeniedError(error)
              ? recordPermissionDenied(dirPath, "readDirectory").pipe(
                  Effect.as<readonly string[]>([]),
                )
              : Effect.succeed<readonly string[]>([]),
          ),
        );

    const readPreambleHead = (filePath: string) =>
      Effect.gen(function* () {
        const info = yield* safeStat(filePath);
        if (info === null || info.type !== "File" || Number(info.size) > MAX_TEX_FILE_BYTES) {
          return null;
        }
        const content = yield* fileSystem
          .readFileString(filePath)
          .pipe(
            Effect.catch((error) =>
              isPermissionDeniedError(error)
                ? recordPermissionDenied(filePath, "readFile").pipe(Effect.as<string | null>(null))
                : Effect.succeed<string | null>(null),
            ),
          );
        return content === null ? null : content.slice(0, MAX_PREAMBLE_CHARS);
      });

    const indexLocalTexmfStyles = (roots: readonly string[]) =>
      Effect.gen(function* () {
        const byPackageName = new Map<string, string>();
        const visitedDirs = new Set<string>();
        let fileCount = 0;

        const walk = (dirPath: string, depth: number): Effect.Effect<void> =>
          Effect.gen(function* () {
            if (depth > MAX_TEXMF_WALK_DEPTH || fileCount >= MAX_TEXMF_STYLE_FILES) return;
            const real = yield* safeRealPath(dirPath);
            if (real === null || visitedDirs.has(real)) return;
            visitedDirs.add(real);

            const entries = [...(yield* safeReadDir(dirPath))].sort();
            for (const entry of entries) {
              if (fileCount >= MAX_TEXMF_STYLE_FILES) return;
              if (entry.startsWith(".")) continue;
              const fullPath = pathService.join(dirPath, entry);
              const info = yield* safeStat(fullPath);
              if (info === null) continue;
              if (info.type === "Directory") {
                yield* walk(fullPath, depth + 1);
              } else if (info.type === "File" && entry.endsWith(".sty")) {
                fileCount += 1;
                const pkgName = entry.slice(0, -4);
                if (!byPackageName.has(pkgName)) {
                  byPackageName.set(pkgName, fullPath);
                }
              }
            }
          });

        for (const root of roots) {
          const latexDir = pathService.join(root, "tex", "latex");
          const latexReal = yield* safeRealPath(latexDir);
          if (latexReal !== null) {
            yield* walk(latexDir, 0);
          } else {
            yield* walk(root, 0);
          }
        }

        return byPackageName;
      });

    const texmfIndex: ReadonlyMap<string, string> = yield* Effect.gen(function* () {
      if (
        !options?.bypassCache &&
        options?.texmfRoots === undefined &&
        texmfIndexCache !== null &&
        texmfIndexCache.expiresAt > now()
      ) {
        return texmfIndexCache.byPackageName;
      }
      const deniedBeforeTexmf = permissionDeniedPaths.size;
      const roots = options?.texmfRoots ?? defaultTexmfRoots(pathService);
      const indexed = yield* indexLocalTexmfStyles(roots);
      if (options?.texmfRoots === undefined && permissionDeniedPaths.size === deniedBeforeTexmf) {
        texmfIndexCache = {
          byPackageName: indexed,
          expiresAt: now() + TEXMF_INDEX_TTL_MS,
        };
      }
      return indexed;
    });

    const discoverProjectTexFiles = (rootCwd: string, rootReal: string | null) =>
      Effect.gen(function* () {
        const discovered: DiscoveredTexFile[] = [];
        const visitedDirs = new Set<string>();
        if (rootReal === null) return discovered;

        const walk = (dirPath: string, depth: number): Effect.Effect<void> =>
          Effect.gen(function* () {
            if (depth > MAX_PROJECT_WALK_DEPTH || discovered.length >= MAX_PROJECT_TEX_FILES) {
              return;
            }
            const real = yield* safeRealPath(dirPath);
            if (
              real === null ||
              !isWithinRoot(pathService, real, rootReal) ||
              visitedDirs.has(real)
            ) {
              return;
            }
            visitedDirs.add(real);

            const entries = yield* safeReadDir(dirPath);
            for (const name of entries) {
              if (discovered.length >= MAX_PROJECT_TEX_FILES) return;
              if (name.startsWith(".") || IGNORED_DIRS.has(name)) continue;
              const fullPath = pathService.join(dirPath, name);
              const realPath = yield* safeRealPath(fullPath);
              if (realPath === null || !isWithinRoot(pathService, realPath, rootReal)) continue;
              const info = yield* safeStat(realPath);
              if (info === null) continue;
              if (info.type === "Directory") {
                if (depth < MAX_PROJECT_WALK_DEPTH) {
                  yield* walk(realPath, depth + 1);
                }
                continue;
              }
              if (info.type !== "File") continue;
              if (name.endsWith(".sty") || name.endsWith(".tex")) {
                const mtimeMs = Option.match(info.mtime, {
                  onNone: () => 0,
                  onSome: (date) => date.getTime(),
                });
                discovered.push({
                  filePath: realPath,
                  ext: name.endsWith(".sty") ? ".sty" : ".tex",
                  mtimeMs,
                });
              }
            }
          });

        yield* walk(rootCwd, 0);
        discovered.sort((left, right) => {
          if (left.ext !== right.ext) return left.ext === ".sty" ? -1 : 1;
          if (left.mtimeMs !== right.mtimeMs) return left.mtimeMs - right.mtimeMs;
          return left.filePath.localeCompare(right.filePath);
        });
        return discovered;
      });

    const macros: Record<string, string> = {};
    const loadedRealPaths = new Set<string>();
    const resolvedCwdReal = normalizedCwd ? yield* safeRealPath(normalizedCwd) : null;

    const loadLatexFile = (filePath: string, depth: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (depth > 4) return;
        const real = yield* safeRealPath(filePath);
        if (real === null || loadedRealPaths.has(real)) return;
        loadedRealPaths.add(real);

        const source = yield* readPreambleHead(real);
        if (source === null) return;

        const fileDir = pathService.dirname(real);

        // 1. Recursively load local \\usepackage / \\RequirePackage dependencies first.
        for (const pkg of extractLatexPackages(source)) {
          const localCandidates: string[] = [pathService.join(fileDir, `${pkg}.sty`)];
          if (normalizedCwd) {
            localCandidates.push(pathService.join(normalizedCwd, `${pkg}.sty`));
          }
          let resolvedPkg: string | null = null;
          for (const candidate of localCandidates) {
            const candidateReal = yield* safeRealPath(candidate);
            if (
              candidateReal !== null &&
              (resolvedCwdReal === null ||
                isWithinRoot(pathService, candidateReal, resolvedCwdReal))
            ) {
              resolvedPkg = candidateReal;
              break;
            }
          }
          if (resolvedPkg === null) {
            resolvedPkg = texmfIndex.get(pkg) ?? null;
          }
          if (resolvedPkg !== null) {
            yield* loadLatexFile(resolvedPkg, depth + 1);
          }
        }

        // 2. Load local \\input / \\include files inside cwd (e.g., \\input{macros}).
        if (resolvedCwdReal !== null) {
          for (const rawInput of extractLatexInputs(source)) {
            const candidates = rawInput.endsWith(".tex")
              ? [rawInput]
              : [`${rawInput}.tex`, rawInput];
            for (const rel of candidates) {
              const candidatePath = pathService.resolve(fileDir, rel);
              const candidateReal = yield* safeRealPath(candidatePath);
              if (
                candidateReal !== null &&
                isWithinRoot(pathService, candidateReal, resolvedCwdReal)
              ) {
                yield* loadLatexFile(candidateReal, depth + 1);
                break;
              }
            }
          }
        }

        // 3. Merge this file's own preamble macro definitions.
        mergeMacros(macros, parseLatexMacros(source));
      });

    // Always load the user's local texmf math.sty (if present) as lowest-precedence baseline,
    // so personal shortcuts work even in non-LaTeX workspaces.
    const baselineMathSty = texmfIndex.get("math");
    if (baselineMathSty !== undefined) {
      yield* loadLatexFile(baselineMathSty, 0);
    }

    // Then scan .sty / .tex files in cwd so project-specific macros override/extend the baseline.
    if (normalizedCwd) {
      const projectFiles = yield* discoverProjectTexFiles(normalizedCwd, resolvedCwdReal);
      for (const file of projectFiles) {
        yield* loadLatexFile(file.filePath, 0);
      }
    }

    if (useCache && permissionDeniedPaths.size === 0) {
      projectMacroCache.set(normalizedCwd, {
        macros,
        expiresAt: now() + PROJECT_CACHE_TTL_MS,
      });
    }

    return macros;
  });
}
