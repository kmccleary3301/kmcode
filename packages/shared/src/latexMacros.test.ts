import { describe, expect, it } from "vite-plus/test";
import {
  extractLatexInputs,
  extractLatexPackages,
  parseLatexMacros,
  stripLatexComments,
} from "./latexMacros.ts";

describe("latexMacros", () => {
  it("strips unescaped comments while preserving escaped percent signs", () => {
    const input = String.raw`
\newcommand{\pct}{100\%} % literal percent
% full line comment
\newcommand{\foo}{bar}
`;
    expect(stripLatexComments(input)).toContain(String.raw`\newcommand{\pct}{100\%}`);
    expect(stripLatexComments(input)).not.toContain("literal percent");
    expect(stripLatexComments(input)).not.toContain("full line comment");
  });

  it("parses newcommand, renewcommand, DeclareMathOperator, and DeclarePairedDelimiter", () => {
    const preamble = String.raw`
\usepackage{minimalreport}
\usepackage{math}
\DeclarePairedDelimiter\norm{\lVert}{\rVert}
\DeclareMathOperator*{\argmax}{arg\,max}
\DeclareMathOperator{\E}{\mathbb{E}}
\DeclareMathOperator{\PR}{\mathbbm{P}}
\DeclareMathOperator{\VV}{\mathcal{V}}
\DeclareMathOperator{\Var}{Var}
\newcommand{\dd}[2]{\frac{\mathrm{d}#1}{\mathrm{d}#2}}
\newcommand{\Sfar}{S_{\mathrm{far}}}
\newcommand{\FG}{\mathrm{FG}}
\renewcommand{\vec}{\operatorname{vec}}
\newcommand{\mybinom}[3][0.8]{\scalebox{#1}{$\dbinom{#2}{#3}$}}
\newcommand{\notiff}{%
  \mathrel{{\ooalign{\hidewidth$\not\phantom{"}$\hidewidth\cr$\iff$}}}}
\newcommand\numberthis{\addtocounter{equation}{1}\tag{\theequation}}

\begin{document}
\newcommand{\IgnoredAfterBody}{nope}
\end{document}
`;

    const macros = parseLatexMacros(preamble);
    expect(macros["\\E"]).toBe("\\mathbb{E}");
    expect(macros["\\PR"]).toBe("\\mathbb{P}");
    expect(macros["\\VV"]).toBe("\\mathcal{V}");
    expect(macros["\\Var"]).toBe("\\operatorname{Var}");
    expect(macros["\\argmax"]).toBe("\\operatorname*{arg\\,max}");
    expect(macros["\\dd"]).toBe("\\frac{\\mathrm{d}#1}{\\mathrm{d}#2}");
    expect(macros["\\Sfar"]).toBe("S_{\\mathrm{far}}");
    expect(macros["\\FG"]).toBe("\\mathrm{FG}");
    expect(macros["\\vec"]).toBe("\\operatorname{vec}");
    expect(macros["\\notiff"]).toBe("\\not\\iff");
    expect(macros["\\norm"]).toBe("\\@ifstar{\\pdstar@norm}{\\pdplain@norm}");
    expect(macros["\\pdstar@norm"]).toBe("\\left\\lVert #1 \\right\\rVert");
    expect(macros["\\pdplain@norm"]).toBe("\\lVert #1 \\rVert");

    // Unsupported macros and post-\begin{document} commands are skipped
    expect(macros["\\mybinom"]).toBeUndefined();
    expect(macros["\\numberthis"]).toBeUndefined();
    expect(macros["\\IgnoredAfterBody"]).toBeUndefined();
  });

  it("extracts package names and preamble inputs", () => {
    const tex = String.raw`
\documentclass{article}
\usepackage[utf8]{inputenc}
\usepackage{amsmath, math, custom-pkg}
\RequirePackage[capitalize]{cleveref}
\input{macros}
\include{defs.tex}
\begin{document}
\input{chapter1}
\end{document}
`;
    expect(extractLatexPackages(tex)).toEqual([
      "inputenc",
      "amsmath",
      "math",
      "custom-pkg",
      "cleveref",
    ]);
    expect(extractLatexInputs(tex)).toEqual(["macros", "defs.tex"]);
  });
});
