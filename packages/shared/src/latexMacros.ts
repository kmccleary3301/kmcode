const MAX_MACRO_BODY_LENGTH = 512;
export const MAX_LATEX_MACROS = 512;

const VALID_MACRO_NAME_PATTERN = /^\\[A-Za-z]+$/u;

const UNSUPPORTED_TEX_PRIMITIVE_PATTERN =
  /\\(?:ooalign|scalebox|resizebox|rotatebox|addtocounter|refstepcounter|stepcounter|newcounter|setcounter|csname|endcsname|expandafter|makeatletter|makeatother|newif|ifx|@ifnextchar|@ifundefined|protect|DeclareRobustCommand|DeclareDocumentCommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand)\b/u;

const DIRECT_MATH_OPERATOR_BODY_PATTERN =
  /^\\(?:mathbb|mathcal|mathfrak|mathscr|mathrm|mathbf|mathsf|mathtt|mathit|bm|boldsymbol|operatorname|widehat|widetilde|overline|underline|overset|underset|varepsilon|varphi|vartheta|varrho|varsigma|epsilon|sum|prod|int)\b/u;

const COMMAND_PATTERN =
  /\\(newcommand|renewcommand|providecommand|DeclareMathOperator|DeclarePairedDelimiter)(\*)?/gu;

const PACKAGE_PATTERN = /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{([^}]+)\}/gu;

const INPUT_PATTERN = /\\(?:input|include)\{([^}]+)\}/gu;

export function stripLatexComments(source: string): string {
  const lines = source.split(/\r?\n/u);
  return lines
    .map((line) => {
      let backslashes = 0;
      for (let index = 0; index < line.length; index += 1) {
        const ch = line[index];
        if (ch === "\\") {
          backslashes += 1;
        } else if (ch === "%" && backslashes % 2 === 0) {
          return line.slice(0, index);
        } else {
          backslashes = 0;
        }
      }
      return line;
    })
    .join("\n");
}

export function extractLatexPreamble(source: string): string {
  const withoutComments = stripLatexComments(source);
  const beginDocIndex = withoutComments.indexOf("\\begin{document}");
  return beginDocIndex >= 0 ? withoutComments.slice(0, beginDocIndex) : withoutComments;
}

interface ParsedArgument {
  readonly value: string;
  readonly endIndex: number;
}

function skipWhitespace(source: string, index: number): number {
  let cursor = index;
  while (cursor < source.length && /\s/u.test(source[cursor] ?? "")) {
    cursor += 1;
  }
  return cursor;
}

function readBalancedGroup(
  source: string,
  startIndex: number,
  openChar: "{" | "[",
  closeChar: "}" | "]",
): ParsedArgument | null {
  if (source[startIndex] !== openChar) return null;
  let depth = 0;
  const contentStart = startIndex + 1;
  for (let index = startIndex; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === "\\" && index + 1 < source.length) {
      index += 1;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return { value: source.slice(contentStart, index), endIndex: index + 1 };
      }
    }
  }
  return null;
}

function readLatexArgument(source: string, startIndex: number): ParsedArgument | null {
  const cursor = skipWhitespace(source, startIndex);
  if (cursor >= source.length) return null;
  if (source[cursor] === "{") {
    return readBalancedGroup(source, cursor, "{", "}");
  }
  const controlSeq = /^\\[A-Za-z@]+|^\\./u.exec(source.slice(cursor));
  if (controlSeq !== null) {
    return { value: controlSeq[0], endIndex: cursor + controlSeq[0].length };
  }
  return { value: source[cursor] ?? "", endIndex: cursor + 1 };
}

function normalizeMacroBody(body: string): string {
  return body.trim().replace(/\\mathbbm\b/gu, "\\mathbb");
}

function isSupportedMacroBody(body: string): boolean {
  if (body.length === 0 || body.length > MAX_MACRO_BODY_LENGTH) return false;
  return !UNSUPPORTED_TEX_PRIMITIVE_PATTERN.test(body);
}

/**
 * Extracts KaTeX-compatible macro definitions from a LaTeX `.tex` or `.sty` preamble.
 *
 * Supports `\\newcommand`, `\\renewcommand`, `\\providecommand`, `\\DeclareMathOperator(*)`,
 * and `\\DeclarePairedDelimiter` (including starred auto-sizing forms via `\\@ifstar`).
 * Macros that rely on TeX-only primitives or optional default arguments are skipped,
 * except `\\notiff` with `\\ooalign` which maps cleanly to `\\not\\iff`.
 */
export function parseLatexMacros(
  source: string,
  options?: { readonly maxMacros?: number },
): Record<string, string> {
  const preamble = extractLatexPreamble(source);
  const maxMacros = options?.maxMacros ?? MAX_LATEX_MACROS;
  const macros: Record<string, string> = {};
  let count = 0;

  const setMacro = (name: string, expansion: string) => {
    if (!(name in macros)) {
      if (count >= maxMacros) return;
      count += 1;
    }
    macros[name] = expansion;
  };

  COMMAND_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COMMAND_PATTERN.exec(preamble)) !== null) {
    const kind = match[1];
    const starred = Boolean(match[2]);
    let cursor = match.index + match[0].length;

    const nameArg = readLatexArgument(preamble, cursor);
    if (nameArg === null) continue;
    const name = nameArg.value.trim();
    cursor = nameArg.endIndex;
    if (!VALID_MACRO_NAME_PATTERN.test(name)) continue;

    if (kind === "DeclareMathOperator") {
      const bodyArg = readLatexArgument(preamble, cursor);
      if (bodyArg === null) continue;
      const body = normalizeMacroBody(bodyArg.value);
      if (!isSupportedMacroBody(body)) continue;
      const expansion = DIRECT_MATH_OPERATOR_BODY_PATTERN.test(body)
        ? body
        : `${starred ? "\\operatorname*{" : "\\operatorname{"}${body}}`;
      setMacro(name, expansion);
      continue;
    }

    if (kind === "DeclarePairedDelimiter") {
      const leftArg = readLatexArgument(preamble, cursor);
      if (leftArg === null) continue;
      const rightArg = readLatexArgument(preamble, leftArg.endIndex);
      if (rightArg === null) continue;
      const left = normalizeMacroBody(leftArg.value);
      const right = normalizeMacroBody(rightArg.value);
      if (!isSupportedMacroBody(left) || !isSupportedMacroBody(right)) continue;
      const base = name.slice(1);
      const starHelper = `\\pdstar@${base}`;
      const plainHelper = `\\pdplain@${base}`;
      setMacro(name, `\\@ifstar{${starHelper}}{${plainHelper}}`);
      setMacro(starHelper, `\\left${left} #1 \\right${right}`);
      setMacro(plainHelper, `${left} #1 ${right}`);
      continue;
    }

    // \newcommand / \renewcommand / \providecommand
    cursor = skipWhitespace(preamble, cursor);
    if (preamble[cursor] === "[") {
      const nargsGroup = readBalancedGroup(preamble, cursor, "[", "]");
      if (nargsGroup === null) continue;
      cursor = skipWhitespace(preamble, nargsGroup.endIndex);
      // Optional default value for arg #1 (e.g. \newcommand{\foo}[3][0.8]{...}) is not
      // representable as a KaTeX string macro.
      if (preamble[cursor] === "[") {
        const defaultGroup = readBalancedGroup(preamble, cursor, "[", "]");
        if (defaultGroup !== null) {
          const skippedBody = readLatexArgument(preamble, defaultGroup.endIndex);
          if (skippedBody !== null) {
            COMMAND_PATTERN.lastIndex = skippedBody.endIndex;
          }
        }
        continue;
      }
    }

    const bodyArg = readLatexArgument(preamble, cursor);
    if (bodyArg === null) continue;
    const rawBody = bodyArg.value.trim();
    if (name === "\\notiff" && rawBody.includes("\\ooalign") && rawBody.includes("\\iff")) {
      setMacro(name, "\\not\\iff");
      continue;
    }
    const body = normalizeMacroBody(rawBody);
    if (!isSupportedMacroBody(body)) continue;
    setMacro(name, body);
  }

  return macros;
}

export function extractLatexPackages(source: string): string[] {
  const preamble = extractLatexPreamble(source);
  const packages: string[] = [];
  const seen = new Set<string>();
  PACKAGE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PACKAGE_PATTERN.exec(preamble)) !== null) {
    const raw = match[1] ?? "";
    for (const part of raw.split(",")) {
      const pkg = part.trim().replace(/\.sty$/u, "");
      if (pkg.length > 0 && /^[A-Za-z0-9_./-]+$/u.test(pkg) && !seen.has(pkg)) {
        seen.add(pkg);
        packages.push(pkg);
      }
    }
  }
  return packages;
}

export function extractLatexInputs(source: string): string[] {
  const preamble = extractLatexPreamble(source);
  const inputs: string[] = [];
  const seen = new Set<string>();
  INPUT_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INPUT_PATTERN.exec(preamble)) !== null) {
    const raw = (match[1] ?? "").trim();
    if (raw.length > 0 && !seen.has(raw)) {
      seen.add(raw);
      inputs.push(raw);
    }
  }
  return inputs;
}
