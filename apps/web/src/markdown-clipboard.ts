/**
 * Converts a DOM selection inside rendered chat markdown back into markdown
 * source so highlight-and-copy keeps formatting (links, emphasis, lists,
 * fences, tables) instead of flattening to plain text. The `text/plain`
 * clipboard flavor carries the markdown; `text/html` carries a sanitized
 * copy of the rendered fragment for rich-paste targets.
 */

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

const SKIPPED_TAGS = new Set(["BUTTON", "INPUT", "SCRIPT", "STYLE", "TEMPLATE"]);
const SKIPPED_CLASS_NAMES = ["select-none", "sr-only"];
const SANITIZED_HTML_SELECTOR = [
  "button",
  "input",
  "script",
  "style",
  "svg",
  '[aria-hidden="true"]',
  ...SKIPPED_CLASS_NAMES.map((className) => `.${className}`),
].join(", ");

export interface MarkdownClipboardPayload {
  text: string;
  html: string;
}

function isSkippedElement(element: Element): boolean {
  if (SKIPPED_TAGS.has(element.tagName) || element.localName === "svg") return true;
  if (element.getAttribute("aria-hidden") === "true") return true;
  return SKIPPED_CLASS_NAMES.some((className) => element.classList.contains(className));
}

/** Hoists surrounding whitespace outside the markers: "` bold `" → " **bold** ". */
function wrapInlineMarker(content: string, marker: string): string {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(content);
  const core = match?.[2] ?? "";
  if (!core) return content;
  return `${match?.[1] ?? ""}${marker}${core}${marker}${match?.[3] ?? ""}`;
}

/**
 * A code element whose pre wrapper fell outside the copied range is still
 * block code, recognizable by its highlighter line spans or embedded
 * newlines. Wrapping it like inline code produces backtick-surrounded
 * shell commands on paste.
 */
function isBlockCodeElement(element: Element, content: string): boolean {
  if (content.includes("\n")) return true;
  for (const child of element.childNodes) {
    if (child.nodeType === ELEMENT_NODE && (child as Element).classList.contains("line")) {
      return true;
    }
  }
  return false;
}

function wrapInlineCode(code: string): string {
  const longestRun = [...(code.match(/`+/g) ?? [])].reduce(
    (max, run) => Math.max(max, run.length),
    0,
  );
  const fence = "`".repeat(Math.max(1, longestRun + (longestRun > 0 ? 1 : 0)));
  const pad = code.startsWith("`") || code.endsWith("`") ? " " : "";
  return `${fence}${pad}${code}${pad}${fence}`;
}

function codeFenceFor(code: string): string {
  const longestRun = [...(code.match(/`{3,}/g) ?? [])].reduce(
    (max, run) => Math.max(max, run.length),
    0,
  );
  return "`".repeat(Math.max(3, longestRun + 1));
}

function resolveCodeBlockLanguage(pre: Element): string | null {
  const declared =
    pre.closest("[data-language]")?.getAttribute("data-language") ??
    /(?:^|\s)language-(\S+)/.exec(pre.querySelector("code")?.className ?? "")?.[1] ??
    null;
  return declared && declared !== "text" ? declared : null;
}

function serializeCodeBlock(pre: Element): string {
  const code = (pre.textContent ?? "").replace(/\n$/, "");
  const fence = codeFenceFor(code);
  return `${fence}${resolveCodeBlockLanguage(pre) ?? ""}\n${code}\n${fence}\n\n`;
}

function serializeTableCell(cell: Element): string {
  return serializeChildren(cell, true).replace(/\n+/g, " ").trim();
}

function tableSeparatorFor(headerCells: Element[]): string {
  const markers = headerCells.map((cell) => {
    const align = (cell as HTMLElement).style?.textAlign ?? cell.getAttribute("align") ?? "";
    if (align === "center") return ":---:";
    if (align === "right") return "---:";
    return "---";
  });
  return `| ${markers.join(" | ")} |`;
}

function serializeTable(table: Element): string {
  const rows = tableRowGroups(table).flat();
  if (rows.length === 0) return "";
  const lines: string[] = [];
  let emittedSeparator = false;
  for (const row of rows) {
    const cells = [...row.children].filter(
      (cell) => cell.tagName === "TH" || cell.tagName === "TD",
    );
    if (cells.length === 0) continue;
    lines.push(`| ${cells.map((cell) => serializeTableCell(cell)).join(" | ")} |`);
    if (!emittedSeparator) {
      lines.push(tableSeparatorFor(cells));
      emittedSeparator = true;
    }
  }
  return `${lines.join("\n")}\n\n`;
}

function serializeListItem(
  item: Element,
  ordered: boolean,
  index: number,
  inTableCell: boolean,
): string {
  const checkbox = item.querySelector(
    ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]',
  );
  const task = checkbox ? `[${(checkbox as HTMLInputElement).checked ? "x" : " "}] ` : "";
  const marker = ordered ? `${index}. ${task}` : `- ${task}`;
  let content = serializeChildren(item, inTableCell)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // Tight list items (no paragraph children) keep nested lists on adjacent lines.
  if (!item.querySelector(":scope > p")) {
    content = content.replace(/\n{2,}/g, "\n");
  }
  const continuationIndent = " ".repeat(marker.length);
  const [first = "", ...rest] = content.split("\n");
  return [
    `${marker}${first}`,
    ...rest.map((line) => (line.length > 0 ? `${continuationIndent}${line}` : line)),
  ].join("\n");
}

function serializeList(list: Element, ordered: boolean, inTableCell: boolean): string {
  const start = Number.parseInt(list.getAttribute("start") ?? "1", 10) || 1;
  const items = [...list.children].filter((child) => child.tagName === "LI");
  if (items.length === 0) return "";
  return `${items.map((item, index) => serializeListItem(item, ordered, start + index, inTableCell)).join("\n")}\n\n`;
}

function serializeBlockquote(quote: Element, inTableCell: boolean): string {
  const content = serializeChildren(quote, inTableCell)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!content) return "";
  const quoted = content
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
  return `${quoted}\n\n`;
}

function serializeDetails(details: Element): string {
  const summary =
    details.querySelector(":scope > [data-markdown-details-summary]")?.textContent?.trim() ??
    "Details";
  const contentNode = details.querySelector(":scope > * [data-markdown-details-content]");
  const content = contentNode ? serializeChildren(contentNode).trim() : "";
  const open = details.getAttribute("data-markdown-details-open") === "true" ? " open" : "";
  return `<details${open}>\n<summary>${summary}</summary>${content ? `\n\n${content}` : ""}\n</details>\n\n`;
}

const INLINE_MARKDOWN =
  /\\(?=[!-/:-@[-`{-~\n]|$)|[`[]|<(?=[A-Za-z/!?])|&(?=#?[A-Za-z0-9]+;)|\*+|_+|~{2,}/g;
const ESCAPED_PUNCTUATION = /\\([!-/:-@[-`{-~])/g;
const DRIVE_COLON = /(^|\W)([A-Za-z]):(?=[\\/])/g;
const ODD_BACKSLASH = /(?:^|[^\\])(?:\\\\)*\\$/;

/** Where a word's unfinished drive path starts, after which backslashes and brackets read literally. */
function driveStartOf(word: string): number {
  const match = /(?:^|\W)[A-Za-z]:[\\/]/.exec(word);
  return match ? match.index + match[0].length - 3 : Infinity;
}

/** Escapes literal inline Markdown in prose while preserving Windows drive paths. */
function escapeProse(text: string): string {
  return text.replace(/\S+/g, (word, wordOffset: number) => {
    const driveStart = driveStartOf(word);
    let bypassDrive = false;
    let prefix = "";
    let prefixCursor = 0;
    const escaped = word.replace(INLINE_MARKDOWN, (match: string, offset: number) => {
      const before = text[wordOffset + offset - 1];
      const after = text[wordOffset + offset + match.length];
      if (match === "\\" && after !== undefined && /[^\S\n]/.test(after)) return match;
      const between = (pattern: RegExp) =>
        before !== undefined && after !== undefined && pattern.test(before) && pattern.test(after);
      if (/[*_~]/.test(match[0]!) && between(/\s/)) return match;
      if (match[0] === "_" && between(/[\p{L}\p{N}]/u)) return match;
      const replacement = match.replace(/[\s\S]/g, "\\$&");
      if (offset < driveStart) {
        prefix += word.slice(prefixCursor, offset) + replacement;
        prefixCursor = offset + match.length;
      } else {
        bypassDrive ||=
          match === "\\"
            ? after === undefined || after === "\n"
            : !(match.length === 1 && ODD_BACKSLASH.test(word.slice(0, offset)));
      }
      return replacement;
    });
    if (escaped === word) return word;
    if (driveStart === Infinity || bypassDrive) return escaped.replace(DRIVE_COLON, "$1$2\\:");
    prefix += word.slice(prefixCursor, driveStart);
    return prefix.replace(DRIVE_COLON, "$1$2\\:") + word.slice(driveStart);
  });
}

function outsideCode(text: string, transform: (prose: string) => string): string {
  const parts = text.split(/(`+[^`]*`+)/g);
  return parts.map((part, index) => (index % 2 === 1 ? part : transform(part))).join("");
}

function markdownAnchor(label: string, href: string, inTableCell: boolean): string {
  const destination = escapeTablePipes(
    href.replace(/[\\()]/g, "\\$&").replaceAll("&", "&amp;"),
    inTableCell,
  );
  // Prose leaves `]` bare, but inside a label it would end the label.
  // Drive paths keep backslash escapes literally, so encode `]` as a character reference there.
  const text = outsideCode(label, (prose) =>
    prose.replace(/\S+/g, (word) => {
      const driveStart = driveStartOf(word);
      return word.replace(/(?<!\\)(?:\\\\)*\]/g, (match: string, offset: number) => {
        const before = match.slice(0, -1);
        const inDrive =
          offset + match.length > driveStart ||
          (before.length === 0 &&
            /(?:^|\W)[A-Za-z]:$/.test(word.slice(Math.max(0, offset - 3), offset)));
        return inDrive ? `${before}&#93;` : `${before}\\]`;
      });
    }),
  );
  return `[${text}](${destination})`;
}

function serializeAnchor(anchor: Element, inTableCell: boolean): string {
  const markdownCopy = anchor.getAttribute("data-markdown-copy");
  if (markdownCopy !== null) return escapeTablePipes(markdownCopy, inTableCell);
  const content = serializeChildren(anchor, inTableCell);
  const href = anchor.getAttribute("href") ?? "";
  if (!/^(?:https?:\/\/|mailto:)/i.test(href)) return content;
  const label = content.trim();
  if (!label) return content;
  // Markdown keeps spaces inside a label, so a padded link pastes back as it rendered.
  if (label !== content) return markdownAnchor(content, href, inTableCell);
  const shown = label.replace(ESCAPED_PUNCTUATION, "$1");
  if (shown === href) return escapeTablePipes(href, inTableCell);
  return markdownAnchor(label, href, inTableCell);
}

/**
 * GFM splits a table row at every unescaped pipe, but its math-aware parsing
 * keeps a formula's pipes in the cell, so formula source is copied unescaped.
 */
function escapeTablePipes(text: string, inTableCell: boolean): string {
  return inTableCell ? text.replaceAll("|", "\\|") : text;
}

function serializeChildren(node: Node, inTableCell = false): string {
  let out = "";
  for (const child of node.childNodes) {
    const next = serializeNode(child, inTableCell);
    // Text ending in an unescaped `!` would turn a following link into an image.
    if (next.startsWith("[") && out.endsWith("!")) {
      let backslashes = 0;
      while (out[out.length - 2 - backslashes] === "\\") backslashes += 1;
      if (backslashes % 2 === 0) out = out.slice(0, -1) + "\\!";
    }
    out += next;
  }
  return out;
}

function serializeNode(node: Node, inTableCell = false): string {
  if (node.nodeType === TEXT_NODE) {
    const text = node.textContent ?? "";
    // Inter-block formatting whitespace from the renderer collapses to a
    // newline; real inline whitespace passes through untouched.
    if (text.includes("\n") && text.trim().length === 0) return "\n";
    return escapeTablePipes(escapeProse(text), inTableCell);
  }
  if (node.nodeType !== ELEMENT_NODE) return "";
  const element = node as Element;
  if (element.hasAttribute("data-markdown-details")) {
    return escapeTablePipes(serializeDetails(element), inTableCell);
  }
  const markdownCopy = element.getAttribute("data-markdown-copy");
  if (markdownCopy !== null) {
    return element.hasAttribute("data-markdown-math")
      ? markdownCopy
      : escapeTablePipes(markdownCopy, inTableCell);
  }
  if (isSkippedElement(element)) return "";

  const headingLevel = /^H([1-6])$/.exec(element.tagName)?.[1];
  if (headingLevel) {
    const content = serializeChildren(element, inTableCell)
      .trim()
      .replace(/(^|[ \t])(#+)$/, "$1\\$2");
    return `${"#".repeat(Number(headingLevel))} ${content}\n\n`;
  }

  switch (element.tagName) {
    case "BR":
      return "\n";
    case "HR":
      return "---\n\n";
    case "P":
      return `${serializeChildren(element, inTableCell).trim()}\n\n`;
    case "PRE":
      return escapeTablePipes(serializeCodeBlock(element), inTableCell);
    case "CODE": {
      const content = escapeTablePipes(element.textContent ?? "", inTableCell);
      if (!content) return "";
      return isBlockCodeElement(element, content) ? content : wrapInlineCode(content);
    }
    case "STRONG":
    case "B":
      return wrapInlineMarker(serializeChildren(element, inTableCell), "**");
    case "EM":
    case "I":
      return wrapInlineMarker(serializeChildren(element, inTableCell), "*");
    case "DEL":
    case "S":
      return wrapInlineMarker(serializeChildren(element, inTableCell), "~~");
    case "A":
      return serializeAnchor(element, inTableCell);
    case "IMG": {
      const alt = escapeTablePipes(element.getAttribute("alt") ?? "", inTableCell);
      const src = escapeTablePipes(element.getAttribute("src") ?? "", inTableCell);
      return alt && src ? `![${alt}](${src})` : "";
    }
    case "UL":
      return serializeList(element, false, inTableCell);
    case "OL":
      return serializeList(element, true, inTableCell);
    case "BLOCKQUOTE":
      return serializeBlockquote(element, inTableCell);
    case "TABLE":
      return escapeTablePipes(serializeTable(element), inTableCell);
    case "DIV":
    case "SECTION":
    case "ARTICLE": {
      const content = serializeChildren(element, inTableCell);
      return content && !content.endsWith("\n") ? `${content}\n` : content;
    }
    default:
      return serializeChildren(element, inTableCell);
  }
}

/**
 * Tracks whether a fragment carries exactly one code block and nothing else a
 * reader would see.
 */
interface SoleCodeBlockScan {
  pre: Element | null;
  other: boolean;
}

function scanForSoleCodeBlock(node: Node, scan: SoleCodeBlockScan): void {
  for (const child of node.childNodes) {
    if (scan.other) return;
    if (child.nodeType === TEXT_NODE) {
      if ((child.textContent ?? "").trim().length > 0) scan.other = true;
      continue;
    }
    if (child.nodeType !== ELEMENT_NODE) continue;
    const element = child as Element;
    // Mirrors serializeNode's order: an element carrying markdown of its own
    // still contributes it even when its tag is otherwise skipped, as a file
    // chip rendered as a button does.
    if (element.hasAttribute("data-markdown-details")) {
      scan.other = true;
      continue;
    }
    const markdownCopy = element.getAttribute("data-markdown-copy");
    if (markdownCopy !== null) {
      if (markdownCopy.trim().length > 0) scan.other = true;
      continue;
    }
    if (isSkippedElement(element)) continue;
    if (element.tagName === "PRE") {
      if (scan.pre) scan.other = true;
      else scan.pre = element;
      continue;
    }
    if (element.tagName === "IMG" || element.tagName === "HR") {
      scan.other = true;
      continue;
    }
    if (element.tagName === "LI") {
      // serializeListItem emits a marker ("- ", "1. ", "[x] ") for every item,
      // so an item that does not hold the block carries content of its own even
      // when it renders no text. An item that wraps the block is just the
      // structure around it, and a pre-only selection would drop the marker too.
      const preBeforeItem = scan.pre;
      scanForSoleCodeBlock(element, scan);
      if (!scan.other && scan.pre === preBeforeItem) scan.other = true;
      continue;
    }
    scanForSoleCodeBlock(element, scan);
  }
}

/**
 * A drag that ends on a block's final newline pulls the closing `pre` into the
 * range, so the fragment holds the whole block even though the user only
 * highlighted code. Re-fencing that pastes stray backticks, so a fragment whose
 * only visible content is one code block copies as plain code, matching a
 * selection that never left the `pre`.
 */
function soleCodeBlock(container: Node): Element | null {
  const scan: SoleCodeBlockScan = { pre: null, other: false };
  scanForSoleCodeBlock(container, scan);
  return scan.other ? null : scan.pre;
}

/** Collapses serializer spacing artifacts without touching fenced code content. */
function tidyMarkdown(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?(?:```|$))/)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replace(/[ \t]+(?=\n)/g, "").replace(/\n{3,}/g, "\n\n"),
    )
    .join("")
    .trim();
}

export function serializeRenderedMarkdownFragment(container: Node): string {
  const codeBlock = soleCodeBlock(container);
  if (codeBlock) return (codeBlock.textContent ?? "").replace(/\n$/, "");
  return tidyMarkdown(serializeChildren(container));
}

export function serializeTableElementToMarkdown(table: Element): string {
  return serializeTable(table).trim();
}

function csvCell(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return /[",\n]/.test(normalized) ? `"${normalized.replaceAll('"', '""')}"` : normalized;
}

export function serializeTableElementToCsv(table: Element): string {
  // Spanned slots stay empty so values after them remain under their headers.
  return tableGrid(table)
    .map((row) => Array.from(row, (slot) => csvCell(slot?.text ?? "")).join(","))
    .join("\n");
}
const TABLE_SECTION_TAGS: Readonly<Record<string, true>> = {
  THEAD: true,
  TBODY: true,
  TFOOT: true,
};
// CJK, emoji, flags and keycaps count as two columns; skip nonspacing marks.
// Text-style symbols count as one unless a variation selector requests emoji presentation.
const WIDE_TABLE_GRAPHEME =
  /\p{Emoji_Presentation}|\ufe0f|\p{Regional_Indicator}|\u20e3|[\u1100-\u115f\u2e80-\u3029\u302e-\u3098\u309b-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{16fe0}-\u{16fe3}\u{16ff0}-\u{191d2}\u{1aff0}-\u{1b2fb}\u{20000}-\u{2fffd}\u{30000}-\u{3fffd}]/u;
const tableGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function escapeTableHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function tableCellSpan(
  cell: Element,
  property: "colSpan" | "rowSpan",
  attribute: "colspan" | "rowspan",
): number {
  const span = (cell as Partial<HTMLTableCellElement>)[property];
  if (typeof span === "number") return span;
  const value = Number.parseInt(cell.getAttribute(attribute) ?? "", 10);
  return Number.isFinite(value) && value >= 0 ? value : 1;
}

function tableCellAlignment(cell: Element | undefined): string {
  if (!cell) return "";
  const alignment = (cell as HTMLElement).style?.textAlign || cell.getAttribute("align") || "";
  return /^(?:start|end|left|right|center|justify)$/iu.test(alignment) ? alignment : "";
}

function tableRowGroups(table: Element): Element[][] {
  const groups: Element[][] = [];
  const footers: Element[][] = [];
  let looseRows: Element[] | null = null;
  for (const child of table.children) {
    if (child.tagName === "TR") {
      if (looseRows === null) {
        looseRows = [];
        groups.push(looseRows);
      }
      looseRows.push(child);
      continue;
    }
    looseRows = null;
    if (!Object.hasOwn(TABLE_SECTION_TAGS, child.tagName)) continue;
    const rows = [...child.children].filter((row) => row.tagName === "TR");
    (child.tagName === "TFOOT" ? footers : groups).push(rows);
  }
  groups.push(...footers);
  return groups;
}
function tableGrid(table: Element): Array<Array<{ text: string; cell: Element } | undefined>> {
  const grid: Array<{
    slots: Array<{ text: string; cell: Element } | undefined>;
    hasCells: boolean;
  }> = [];
  for (const group of tableRowGroups(table)) {
    const start = grid.length;
    for (const _row of group) grid.push({ slots: [], hasCells: false });
    group.forEach((row, rowOffset) => {
      const gridRow = grid[start + rowOffset]!;
      let column = 0;
      for (const cell of row.children) {
        if (cell.tagName !== "TH" && cell.tagName !== "TD") continue;
        gridRow.hasCells = true;
        while (gridRow.slots[column]) column++;
        const text = (cell.textContent ?? "").replace(/\s+/g, " ").trim();
        const columnSpan = Math.max(1, tableCellSpan(cell, "colSpan", "colspan"));
        const remainingRows = group.length - rowOffset;
        const rowSpan = Math.min(
          tableCellSpan(cell, "rowSpan", "rowspan") || remainingRows,
          remainingRows,
        );
        for (let down = 0; down < rowSpan; down++) {
          for (let across = 0; across < columnSpan; across++) {
            grid[start + rowOffset + down]!.slots[column + across] = {
              text: down === 0 && across === 0 ? text : "",
              cell,
            };
          }
        }
        column += columnSpan;
      }
    });
  }
  return grid.filter((row) => row.hasCells).map((row) => row.slots);
}

function tableTextWidth(text: string): number {
  let width = 0;
  for (const { segment } of tableGraphemes.segment(text)) {
    width += WIDE_TABLE_GRAPHEME.test(segment) ? 2 : 1;
  }
  return width;
}

function padTableCell(text: string, width: number, alignment: string): string {
  const gap = Math.max(0, width - tableTextWidth(text));
  if (alignment === "right" || alignment === "end") return " ".repeat(gap) + text;
  if (alignment === "center") {
    const left = Math.floor(gap / 2);
    return " ".repeat(left) + text + " ".repeat(gap - left);
  }
  return text + " ".repeat(gap);
}

/** Space-aligned text with an HTML preformatted flavor for chat applications. */
export function serializeTableElementForChat(table: Element): MarkdownClipboardPayload {
  const rows = tableGrid(table);
  if (rows.length === 0) return { text: "", html: "" };
  const columnCount = Math.max(...rows.map((row) => row.length));
  const cells = rows.map((row) =>
    Array.from({ length: columnCount }, (_, column) => row[column]?.text ?? ""),
  );
  const widths = Array.from({ length: columnCount }, (_, column) =>
    Math.max(1, ...cells.map((row) => tableTextWidth(row[column] ?? ""))),
  );
  const alignments = widths.map((_, column) => tableCellAlignment(rows[0]?.[column]?.cell));
  const line = (row: string[]) =>
    widths
      .map((width, column) => padTableCell(row[column] ?? "", width, alignments[column] ?? ""))
      .join("  ")
      .trimEnd();
  const [header = [], ...body] = cells;
  const aligned = [
    line(header),
    widths.map((width) => "-".repeat(width)).join("  "),
    ...body.map(line),
  ].join("\n");
  const fence = codeFenceFor(aligned);
  return {
    text: `${fence}\n${aligned}\n${fence}`,
    html: `<pre>${escapeTableHtml(aligned)}</pre>`,
  };
}

function tableCellContentHtml(node: Node): string {
  if (node.nodeType === 3) return escapeTableHtml(node.textContent ?? "");
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  if (
    element.tagName === "BUTTON" ||
    element.tagName === "INPUT" ||
    element.tagName === "SVG" ||
    element.getAttribute("aria-hidden") === "true"
  ) {
    return "";
  }
  const math = element.getAttribute("data-markdown-copy");
  if (element.hasAttribute("data-markdown-math") && math !== null) {
    return escapeTableHtml(math);
  }
  if (element.tagName === "BR") return "<br>";
  const content = [...element.childNodes].map(tableCellContentHtml).join("");
  switch (element.tagName) {
    case "B":
    case "STRONG":
    case "I":
    case "EM":
    case "DEL":
    case "S":
    case "CODE":
    case "PRE":
    case "P":
    case "UL":
    case "OL":
    case "LI":
    case "BLOCKQUOTE":
      return `<${element.localName}>${content}</${element.localName}>`;
    case "A": {
      const href = element.getAttribute("href");
      return href && /^(?:https?:|mailto:)/iu.test(href)
        ? `<a href="${escapeTableHtml(href)}">${content}</a>`
        : content;
    }
    case "IMG":
      return escapeTableHtml(element.getAttribute("alt") ?? "");
    default:
      return content;
  }
}

/** Inline-styled table HTML without application chrome or unsafe source attributes. */
export function serializeTableElementToHtml(table: Element): string {
  const sections: string[] = [];
  let looseRows: Element[] = [];
  const appendSection = (tag: string, rows: ReadonlyArray<Element>) => {
    const rendered = rows
      .map((row) => {
        const cells = [...row.children].filter(
          (cell) => cell.tagName === "TH" || cell.tagName === "TD",
        );
        if (cells.length === 0) return null;
        const html = cells
          .map((cell) => {
            const tagName = cell.tagName === "TH" ? "th" : "td";
            const alignment = tableCellAlignment(cell);
            const style =
              tagName === "th"
                ? "border:1px solid #d0d7de;padding:6px 12px;vertical-align:top;background-color:#f6f8fa;color:#1f2328;font-weight:600"
                : "border:1px solid #d0d7de;padding:6px 12px;vertical-align:top";
            const alignmentStyle = alignment ? `;text-align:${alignment}` : "";
            const columnSpan = tableCellSpan(cell, "colSpan", "colspan");
            const rowSpan = tableCellSpan(cell, "rowSpan", "rowspan");
            const spans = `${columnSpan > 1 ? ` colspan="${columnSpan}"` : ""}${
              rowSpan !== 1 ? ` rowspan="${rowSpan}"` : ""
            }`;
            const content = [...cell.childNodes].map(tableCellContentHtml).join("");
            return `<${tagName} style="${style}${alignmentStyle}"${spans}>${content}</${tagName}>`;
          })
          .join("");
        return `    <tr>${html}</tr>`;
      })
      .filter((line): line is string => line !== null);
    if (rendered.length > 0) {
      sections.push(`  <${tag}>`, ...rendered, `  </${tag}>`);
    }
  };
  for (const child of table.children) {
    if (child.tagName === "TR") {
      looseRows.push(child);
      continue;
    }
    if (!Object.hasOwn(TABLE_SECTION_TAGS, child.tagName)) continue;
    appendSection("tbody", looseRows);
    looseRows = [];
    appendSection(
      child.localName,
      [...child.children].filter((row) => row.tagName === "TR"),
    );
  }
  appendSection("tbody", looseRows);
  if (sections.length === 0) return "";
  return [`<table style="border-collapse:collapse">`, ...sections, `</table>`].join("\n");
}

function sanitizedHtmlFrom(container: Element): string {
  for (const node of container.querySelectorAll(SANITIZED_HTML_SELECTOR)) {
    if (
      node.classList.contains("chat-markdown-file-link") ||
      node.closest(".chat-markdown-file-link")
    ) {
      if (node.getAttribute("aria-hidden") === "true" || node.localName === "svg") {
        node.remove();
      }
      continue;
    }
    node.remove();
  }
  return `<meta charset="utf-8">${container.innerHTML}`;
}

export function chatMarkdownClipboardPayload(
  selection: Selection,
): MarkdownClipboardPayload | null {
  const texts: string[] = [];
  const htmls: string[] = [];
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index);
    if (range.collapsed) continue;
    const container = document.createElement("div");
    container.appendChild(range.cloneContents());
    const ancestor = range.commonAncestorContainer;
    const ancestorElement =
      ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
    if (ancestorElement?.closest("pre")) {
      const text = range.toString();
      if (text) {
        texts.push(text);
        htmls.push(sanitizedHtmlFrom(container));
      }
      continue;
    }
    const text = serializeRenderedMarkdownFragment(container);
    if (!text) continue;
    texts.push(text);
    htmls.push(sanitizedHtmlFrom(container));
  }
  if (texts.length === 0) return null;
  return { text: texts.join("\n\n"), html: htmls.join("") };
}
