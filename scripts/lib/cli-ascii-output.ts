import ts from "typescript-legacy";

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

const NON_ASCII_PATTERN = /[^\x00-\x7f]/;

function formatBmpEscape(codeUnit: number): string {
  return `\\u${codeUnit.toString(16).padStart(4, "0")}`;
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

function escapeStringOrTemplateBody(body: string): string {
  let out = "";
  for (let i = 0; i < body.length;) {
    const ch = body[i];
    if (ch === "\\" && i + 1 < body.length) {
      const next = body.charCodeAt(i + 1);
      if (next === 0x2028 || next === 0x2029) {
        // Escaped LS/PS is a line continuation and evaluates to nothing.
        i += 2;
        continue;
      }
      if (next > 0x7f) {
        out += formatBmpEscape(next);
        i += 2;
        continue;
      }
      out += body.slice(i, i + 2);
      i += 2;
      continue;
    }
    const code = body.charCodeAt(i);
    if (code > 0x7f) {
      out += formatBmpEscape(code);
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function escapeRegexBody(body: string, unicodeMode: boolean): string {
  let out = "";
  for (let i = 0; i < body.length;) {
    const ch = body[i];
    if (ch === "\\" && i + 1 < body.length) {
      const next = body.charCodeAt(i + 1);
      if (next > 0x7f) {
        if (unicodeMode && isHighSurrogate(next) && i + 2 < body.length) {
          const low = body.charCodeAt(i + 2);
          if (isLowSurrogate(low)) {
            const codePoint = ((next - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
            out += `\\u{${codePoint.toString(16)}}`;
            i += 3;
            continue;
          }
        }
        out += formatBmpEscape(next);
        i += 2;
        continue;
      }
      out += body.slice(i, i + 2);
      i += 2;
      continue;
    }
    const code = body.charCodeAt(i);
    if (code > 0x7f) {
      if (unicodeMode && isHighSurrogate(code) && i + 1 < body.length) {
        const low = body.charCodeAt(i + 1);
        if (isLowSurrogate(low)) {
          const codePoint = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
          out += `\\u{${codePoint.toString(16)}}`;
          i += 2;
          continue;
        }
      }
      out += formatBmpEscape(code);
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function escapeIdentifierText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length;) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) {
      if (isHighSurrogate(code) && i + 1 < text.length) {
        const low = text.charCodeAt(i + 1);
        if (isLowSurrogate(low)) {
          const codePoint = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
          out += `\\u{${codePoint.toString(16)}}`;
          i += 2;
          continue;
        }
      }
      out += formatBmpEscape(code);
      i += 1;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function isStringRawTag(tag: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(tag) &&
    ts.isIdentifier(tag.expression) &&
    tag.expression.text === "String" &&
    tag.name.text === "raw"
  );
}

function isInsideStringRawTemplate(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (ts.isTaggedTemplateExpression(current)) {
      return isStringRawTag(current.tag);
    }
    if (!ts.isTemplateExpression(current) && !ts.isTemplateSpan(current)) {
      return false;
    }
    current = current.parent;
  }
  return false;
}

/**
 * Rewrite non-ASCII characters in emitted JavaScript to ASCII Unicode escapes.
 *
 * V8 stores a script's full source text as two-byte UTF-16 if even a single
 * non-ASCII character appears anywhere in the chunk. KM's pinned `vite-plus`
 * (`rolldown@1.0.0-rc.17`) does not yet support Rolldown's `output.charset`,
 * so this post-minification pass keeps emitted chunks one-byte ASCII without
 * altering runtime semantics (`String.raw` templates are left untouched so
 * raw strings remain exact).
 */
export function escapeNonAsciiJavaScript(source: string): string {
  if (!NON_ASCII_PATTERN.test(source)) {
    return source;
  }

  const sourceFile = ts.createSourceFile(
    "chunk.mjs",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const edits: TextEdit[] = [];
  const seenComments = new Set<number>();

  const collectComments = (ranges: ReadonlyArray<ts.CommentRange> | undefined): void => {
    if (!ranges) return;
    for (const range of ranges) {
      if (seenComments.has(range.pos)) continue;
      seenComments.add(range.pos);
      const raw = source.slice(range.pos, range.end);
      if (!NON_ASCII_PATTERN.test(raw)) continue;
      edits.push({
        start: range.pos,
        end: range.end,
        replacement: escapeIdentifierText(raw),
      });
    }
  };

  const visit = (node: ts.Node): void => {
    collectComments(ts.getLeadingCommentRanges(source, node.getFullStart()));
    collectComments(ts.getTrailingCommentRanges(source, node.getEnd()));

    const start = node.getStart(sourceFile);
    const end = node.getEnd();

    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral: {
        const raw = source.slice(start, end);
        if (NON_ASCII_PATTERN.test(raw) && raw.length >= 2) {
          const quote = raw[0];
          const body = raw.slice(1, -1);
          edits.push({
            start,
            end,
            replacement: `${quote}${escapeStringOrTemplateBody(body)}${quote}`,
          });
        }
        return;
      }
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral: {
        if (!isInsideStringRawTemplate(node)) {
          const raw = source.slice(start, end);
          if (NON_ASCII_PATTERN.test(raw) && raw.length >= 2) {
            edits.push({
              start,
              end,
              replacement: `\`${escapeStringOrTemplateBody(raw.slice(1, -1))}\``,
            });
          }
        }
        return;
      }
      case ts.SyntaxKind.TemplateHead: {
        if (!isInsideStringRawTemplate(node)) {
          const raw = source.slice(start, end);
          if (NON_ASCII_PATTERN.test(raw) && raw.length >= 3) {
            edits.push({
              start,
              end,
              replacement: `\`${escapeStringOrTemplateBody(raw.slice(1, -2))}\${`,
            });
          }
        }
        return;
      }
      case ts.SyntaxKind.TemplateMiddle: {
        if (!isInsideStringRawTemplate(node)) {
          const raw = source.slice(start, end);
          if (NON_ASCII_PATTERN.test(raw) && raw.length >= 3) {
            edits.push({
              start,
              end,
              replacement: `}${escapeStringOrTemplateBody(raw.slice(1, -2))}\${`,
            });
          }
        }
        return;
      }
      case ts.SyntaxKind.TemplateTail: {
        if (!isInsideStringRawTemplate(node)) {
          const raw = source.slice(start, end);
          if (NON_ASCII_PATTERN.test(raw) && raw.length >= 2) {
            edits.push({
              start,
              end,
              replacement: `}${escapeStringOrTemplateBody(raw.slice(1, -1))}\``,
            });
          }
        }
        return;
      }
      case ts.SyntaxKind.RegularExpressionLiteral: {
        const raw = source.slice(start, end);
        if (NON_ASCII_PATTERN.test(raw)) {
          const lastSlash = raw.lastIndexOf("/");
          if (lastSlash > 0) {
            const body = raw.slice(1, lastSlash);
            const flags = raw.slice(lastSlash + 1);
            const unicodeMode = flags.includes("u") || flags.includes("v");
            edits.push({
              start,
              end,
              replacement: `/${escapeRegexBody(body, unicodeMode)}/${flags}`,
            });
          }
        }
        return;
      }
      case ts.SyntaxKind.Identifier:
      case ts.SyntaxKind.PrivateIdentifier: {
        const raw = source.slice(start, end);
        if (NON_ASCII_PATTERN.test(raw)) {
          edits.push({
            start,
            end,
            replacement: escapeIdentifierText(raw),
          });
        }
        return;
      }
      default:
        ts.forEachChild(node, visit);
    }
  };

  visit(sourceFile);
  collectComments(ts.getLeadingCommentRanges(source, sourceFile.endOfFileToken.getFullStart()));

  if (edits.length === 0) {
    return source;
  }

  edits.sort((left, right) => left.start - right.start);

  let output = "";
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) {
      continue;
    }
    output += source.slice(cursor, edit.start);
    output += edit.replacement;
    cursor = edit.end;
  }
  output += source.slice(cursor);
  return output;
}
