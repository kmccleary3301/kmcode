import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { clearLatexMacroCache, resolveProjectLatexMacros } from "./LatexMacroResolver.ts";

it.layer(NodeServices.layer)("LatexMacroResolver", (it) => {
  it.effect(
    "loads personal texmf math.sty through symlinks and overlays project-local .tex macros",
    () =>
      Effect.gen(function* () {
        clearLatexMacroCache();
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;

        const realTexmf = yield* fileSystem.makeTempDirectoryScoped({ prefix: "texmf-real-" });
        const symlinkContainer = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "texmf-link-",
        });
        const texmfLink = pathService.join(symlinkContainer, "texmf");
        yield* fileSystem.symlink(realTexmf, texmfLink);

        const localLatexDir = pathService.join(realTexmf, "tex", "latex", "local");
        yield* fileSystem.makeDirectory(localLatexDir, { recursive: true });
        yield* fileSystem.writeFileString(
          pathService.join(localLatexDir, "math.sty"),
          String.raw`
\ProvidesPackage{math}
\DeclareMathOperator{\E}{\mathbb{E}}
\DeclareMathOperator{\VV}{\mathcal{V}}
\DeclareMathOperator{\PR}{\mathbbm{P}}
\DeclarePairedDelimiter\norm{\lVert}{\rVert}
\newcommand{\notiff}{\mathrel{{\ooalign{\hidewidth$\not\phantom{"}$\hidewidth\cr$\iff$}}}}
\newcommand{\Sfar}{S_{\mathrm{default}}}
`,
        );

        const projectDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "latex-project-" });
        yield* fileSystem.writeFileString(
          pathService.join(projectDir, "paper.tex"),
          String.raw`
\documentclass{article}
\usepackage{math}
\input{defs}
\newcommand{\Sfar}{S_{\mathrm{far}}}
\newcommand{\FG}{\mathrm{FG}}
\begin{document}
$\E[X]$
\end{document}
`,
        );
        yield* fileSystem.writeFileString(
          pathService.join(projectDir, "defs.tex"),
          String.raw`\newcommand{\Snear}{S_{\mathrm{near}}}`,
        );

        const macros = yield* resolveProjectLatexMacros(projectDir, {
          texmfRoots: [texmfLink],
          bypassCache: true,
        });

        expect(macros["\\E"]).toBe("\\mathbb{E}");
        expect(macros["\\VV"]).toBe("\\mathcal{V}");
        expect(macros["\\PR"]).toBe("\\mathbb{P}");
        expect(macros["\\notiff"]).toBe("\\not\\iff");
        expect(macros["\\norm"]).toBe("\\@ifstar{\\pdstar@norm}{\\pdplain@norm}");
        // Project definitions override texmf baseline and include \input files
        expect(macros["\\Sfar"]).toBe("S_{\\mathrm{far}}");
        expect(macros["\\Snear"]).toBe("S_{\\mathrm{near}}");
        expect(macros["\\FG"]).toBe("\\mathrm{FG}");
      }),
  );

  it.effect("still loads baseline math.sty when cwd has no .tex files", () =>
    Effect.gen(function* () {
      clearLatexMacroCache();
      const fileSystem = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;

      const texmfDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "texmf-base-" });
      const localLatexDir = pathService.join(texmfDir, "tex", "latex");
      yield* fileSystem.makeDirectory(localLatexDir, { recursive: true });
      yield* fileSystem.writeFileString(
        pathService.join(localLatexDir, "math.sty"),
        String.raw`\DeclareMathOperator{\E}{\mathbb{E}}`,
      );

      const emptyProject = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "non-latex-project-",
      });
      const macros = yield* resolveProjectLatexMacros(emptyProject, {
        texmfRoots: [texmfDir],
        bypassCache: true,
      });

      expect(macros).toEqual({ "\\E": "\\mathbb{E}" });
    }),
  );

  it.effect("does not cache empty results when filesystem access fails with EPERM", () =>
    Effect.gen(function* () {
      clearLatexMacroCache();
      const realFs = yield* FileSystem.FileSystem;
      const pathService = yield* Path.Path;

      const projectDir = yield* realFs.makeTempDirectoryScoped({ prefix: "latex-eperm-" });
      yield* realFs.writeFileString(
        pathService.join(projectDir, "paper.tex"),
        String.raw`\newcommand{\Sfar}{S_{\mathrm{far}}}`,
      );

      let denyAccess = true;
      const gatedFs = FileSystem.makeNoop({
        ...realFs,
        readDirectory: (dirPath, options) =>
          denyAccess && dirPath === projectDir
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "readDirectory",
                  pathOrDescriptor: dirPath,
                  cause: Object.assign(
                    new Error(`EPERM: operation not permitted, scandir '${dirPath}'`),
                    {
                      code: "EPERM",
                    },
                  ),
                }),
              )
            : realFs.readDirectory(dirPath, options),
      });

      const first = yield* resolveProjectLatexMacros(projectDir, {
        now: () => 1_000,
      }).pipe(Effect.provideService(FileSystem.FileSystem, gatedFs));
      expect(first["\\Sfar"]).toBeUndefined();

      denyAccess = false;
      const second = yield* resolveProjectLatexMacros(projectDir, {
        now: () => 1_500,
      }).pipe(Effect.provideService(FileSystem.FileSystem, gatedFs));
      expect(second["\\Sfar"]).toBe("S_{\\mathrm{far}}");
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "does not discover project macros through symlinks outside the project root",
    () =>
      Effect.gen(function* () {
        clearLatexMacroCache();
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;

        const projectDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "latex-project-symlink-",
        });
        const outsideDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "latex-outside-symlink-",
        });
        const outsideSubdir = pathService.join(outsideDir, "nested");
        yield* fileSystem.makeDirectory(outsideSubdir);

        const outsideFile = pathService.join(outsideDir, "outside-file.tex");
        yield* fileSystem.writeFileString(
          outsideFile,
          String.raw`\newcommand{\OutsideFile}{outside file}`,
        );
        const outsideDirectoryFile = pathService.join(outsideSubdir, "outside-directory.tex");
        yield* fileSystem.writeFileString(
          outsideDirectoryFile,
          String.raw`\newcommand{\OutsideDirectory}{outside directory}`,
        );

        yield* fileSystem.writeFileString(
          pathService.join(projectDir, "paper.tex"),
          String.raw`\newcommand{\Inside}{inside}`,
        );
        yield* fileSystem.symlink(outsideFile, pathService.join(projectDir, "outside-file.tex"));
        yield* fileSystem.symlink(outsideSubdir, pathService.join(projectDir, "outside-directory"));

        const macros = yield* resolveProjectLatexMacros(projectDir, {
          texmfRoots: [],
          bypassCache: true,
        });

        expect(macros["\\Inside"]).toBe("inside");
        expect(macros["\\OutsideFile"]).toBeUndefined();
        expect(macros["\\OutsideDirectory"]).toBeUndefined();
      }),
  );
});
