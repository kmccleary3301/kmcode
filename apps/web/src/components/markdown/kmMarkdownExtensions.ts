import {
  codexFileCitationMarkdown,
  resolveCodexFileCitationLink,
} from "@t3tools/shared/codexFileCitations";
import {
  resolveCodexArtifactTemplate,
  type CodexArtifactTemplate,
} from "@t3tools/shared/codexArtifactTemplates";
import { isMarkdownFileLinkLabel } from "@t3tools/shared/markdownLinks";
import { collectComposerModelMentions } from "@t3tools/client-runtime/composer-model-mentions";
import type { Block, InlineNode, InlineExtension, MathParseOptions } from "@stream-mdx/core";
import type { EngineExtensions } from "@stream-mdx/worker/engine";
import type { DocumentPlugin } from "@stream-mdx/plugins";
import type { StreamingFeatureFlags } from "@stream-mdx/react";
import { InlineContext } from "@lezer/markdown";

export const KM_MARKDOWN_EXTENSION_ID = "km-markdown-stream-mdx-1.2-v7";

type KmMarkdownInitOptions = {
  readonly docPlugins: StreamingFeatureFlags;
  readonly mathOptions: MathParseOptions;
};

const kmMarkdownLookaheadBudgets: NonNullable<StreamingFeatureFlags["lookaheadBudgets"]> = {
  // Keep previewing new spans well into long, multiline thinking blocks.
  maxScanChars: 8192,
  maxNewlines: 32,
  maxSyntheticOps: 6,
  maxNestingDepth: 8,
  maxValidationFailures: 1,
  maxProviderMs: 5,
};

const kmMarkdownDocumentPluginOptions = {
  lookaheadBudgets: kmMarkdownLookaheadBudgets,
  autolinkSingleLabelHosts: true,
  mathPipesInTables: true,
} satisfies Pick<
  StreamingFeatureFlags,
  "lookaheadBudgets" | "autolinkSingleLabelHosts" | "mathPipesInTables"
>;

const kmMarkdownMathOptions: MathParseOptions = { singleDollar: "currency-safe" };

export function createKmMarkdownInitOptions(
  softBreaks: NonNullable<StreamingFeatureFlags["softBreaks"]> = "preserve",
): KmMarkdownInitOptions {
  return {
    docPlugins: {
      tables: true,
      math: true,
      html: true,
      footnotes: true,
      callouts: "github-alerts",
      softBreaks,
      formatAnticipation: { inline: true, mathInline: true, mathBlock: true },
      codeHighlighting: "incremental",
      listIndentation: true,
      ...kmMarkdownDocumentPluginOptions,
    },
    mathOptions: kmMarkdownMathOptions,
  };
}

interface ParsedDirectiveAttributes {
  readonly attributes: Readonly<Record<string, string | null>>;
  readonly end: number;
}

function isDirectiveNameEnd(source: string, index: number): boolean {
  const codePoint = source.codePointAt(index);
  if (codePoint === undefined) return true;
  if (codePoint === 45 || codePoint === 95) return false;
  return /[\p{White_Space}\p{P}]/u.test(String.fromCodePoint(codePoint));
}

function hasOddBackslashEscape(source: string, position: number): boolean {
  let backslashes = 0;
  for (let index = position - 1; index >= 0 && source[index] === "\\"; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function parseAttributeBlock(source: string, start: number): ParsedDirectiveAttributes | null {
  if (source[start] !== "{") return null;
  const attributes: Record<string, string | null> = {};
  let index = start + 1;

  while (index < source.length) {
    while (/[\p{White_Space}]/u.test(source[index] ?? "")) index += 1;
    if (source[index] === "}") return { attributes, end: index + 1 };
    const nameStart = index;
    while (/[A-Za-z0-9_-]/u.test(source[index] ?? "")) index += 1;
    if (index === nameStart) return null;
    const name = source.slice(nameStart, index);
    while (/[\p{White_Space}]/u.test(source[index] ?? "")) index += 1;

    if (source[index] !== "=") {
      attributes[name] = null;
      continue;
    }

    index += 1;
    while (/[\p{White_Space}]/u.test(source[index] ?? "")) index += 1;
    const quote = source[index];
    if (quote === '"' || quote === "'") {
      index += 1;
      let value = "";
      let closed = false;
      while (index < source.length) {
        const character = source[index];
        if (character === "\\" && index + 1 < source.length) {
          value += source[index + 1];
          index += 2;
        } else if (character === quote) {
          index += 1;
          closed = true;
          break;
        } else if (character === "\n" || character === "\r") {
          return null;
        } else {
          value += character;
          index += 1;
        }
      }
      if (!closed) return null;
      attributes[name] = value;
      continue;
    }

    const valueStart = index;
    while (index < source.length && !/[\p{White_Space}{}]/u.test(source[index] ?? "")) index += 1;
    if (index === valueStart) return null;
    attributes[name] = source.slice(valueStart, index);
  }
  return null;
}

function closeBracket(source: string, start: number): number | null {
  if (source[start] !== "[") return null;
  let depth = 1;
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index];
    if (character === "\\") {
      index += 1;
    } else if (character === "[") {
      depth += 1;
    } else if (character === "]") {
      depth -= 1;
      if (depth === 0) return index + 1;
    } else if (character === "\n" || character === "\r") {
      return null;
    }
  }
  return null;
}

function parseTextCitation(source: string, start: number): ParsedDirectiveAttributes | null {
  const prefix = ":codex-file-citation";
  if (!source.startsWith(prefix, start)) return null;
  let index = start + prefix.length;
  if (!isDirectiveNameEnd(source, index)) return null;
  if (source[index] === "[") {
    const labelEnd = closeBracket(source, index);
    if (labelEnd === null) return null;
    index = labelEnd;
  }
  while (/[ \t]/u.test(source[index] ?? "")) index += 1;
  return parseAttributeBlock(source, index);
}

function parseArtifactTemplateDirective(
  source: string,
  start: number,
): ParsedDirectiveAttributes | null {
  const prefix = "::artifact-template";
  if (!source.startsWith(prefix, start)) return null;
  let index = start + prefix.length;
  if (!isDirectiveNameEnd(source, index)) return null;
  while (/[ \t]/u.test(source[index] ?? "")) index += 1;
  return parseAttributeBlock(source, index);
}

function citationNode(source: string, parsed: ParsedDirectiveAttributes): InlineNode | null {
  const citation = resolveCodexFileCitationLink(parsed.attributes);
  if (citation === null) return null;
  return {
    kind: "plugin",
    name: "file-citation",
    attrs: {
      path: citation.path,
      href: citation.href,
      label: citation.label,
      copy: codexFileCitationMarkdown(citation),
      ...(citation.lineRangeStart === undefined
        ? {}
        : { lineRangeStart: String(citation.lineRangeStart) }),
    },
    raw: source,
  };
}

function createFileCitationExtension(): InlineExtension {
  const nodeName = "CodexFileCitation";
  return {
    name: "codex-file-citation",
    lezer: {
      defineNodes: [nodeName],
      parseInline: [
        {
          name: nodeName,
          before: "Link",
          parse(context, _next, position) {
            const localPosition = position - context.offset;
            if (
              localPosition < 0 ||
              context.text[localPosition] !== ":" ||
              context.text[localPosition - 1] === ":" ||
              hasOddBackslashEscape(context.text, localPosition)
            ) {
              return -1;
            }
            const parsed = parseTextCitation(context.text, localPosition);
            if (parsed === null) return -1;
            if (citationNode(context.text.slice(localPosition, parsed.end), parsed) === null)
              return -1;
            return context.addElement(context.elt(nodeName, position, context.offset + parsed.end));
          },
        },
      ],
    },
    toInline(element, text) {
      const parsed = parseTextCitation(text, element.from);
      if (parsed === null) return null;
      return citationNode(text.slice(element.from, parsed.end), parsed);
    },
  };
}

interface ParsedPullRequestReference {
  readonly kind: "issue" | "commit";
  readonly value: string;
  readonly end: number;
}

function parsePullRequestReference(
  source: string,
  start: number,
): ParsedPullRequestReference | null {
  const previous = source[start - 1];
  if (source[start] === "#") {
    if (previous !== undefined && /[A-Za-z0-9_&]/u.test(previous)) return null;
    const match = /^#([1-9]\d*)(?![A-Za-z0-9_])/u.exec(source.slice(start));
    return match?.[1] === undefined
      ? null
      : { kind: "issue", value: match[1], end: start + match[0].length };
  }
  if (
    !/[0-9a-f]/iu.test(source[start] ?? "") ||
    (previous !== undefined && !/[\s([{]/u.test(previous))
  ) {
    return null;
  }
  const commit = /^[0-9a-f]{40}(?![A-Za-z0-9_])/iu.exec(source.slice(start));
  return commit?.[0] === undefined
    ? null
    : { kind: "commit", value: commit[0], end: start + commit[0].length };
}

function createModelMentionExtension(): InlineExtension {
  const nodeName = "ModelMention";
  return {
    name: "model-mention",
    lezer: {
      defineNodes: [nodeName],
      parseInline: [
        {
          name: nodeName,
          before: "Link",
          parse(context, next, position) {
            if (next !== 109 || context.hasOpenLink) return -1;
            const start = position - context.offset;
            if (!context.text.startsWith("model:", start)) return -1;
            const mention = collectComposerModelMentions(context.text).find(
              (item) => item.start === start,
            );
            return mention
              ? context.addElement(context.elt(nodeName, position, context.offset + mention.end))
              : -1;
          },
        },
      ],
    },
    toInline(element, text) {
      const raw = text.slice(element.from, element.to);
      const mention = collectComposerModelMentions(raw)[0];
      if (!mention) return null;
      return {
        kind: "plugin",
        name: "model-mention",
        raw,
        attrs: { instanceId: mention.instanceId, model: mention.model },
      };
    },
  };
}

function createPullRequestReferenceExtension(): InlineExtension {
  const nodeName = "PullRequestReference";
  return {
    name: "pr-reference",
    lezer: {
      defineNodes: [nodeName],
      parseInline: [
        {
          name: nodeName,
          before: "Link",
          parse(context, _next, position) {
            const localPosition = position - context.offset;
            if (localPosition < 0) return -1;
            const parsed = parsePullRequestReference(context.text, localPosition);
            return parsed === null
              ? -1
              : context.addElement(context.elt(nodeName, position, context.offset + parsed.end));
          },
        },
      ],
    },
    toInline(element, text) {
      const parsed = parsePullRequestReference(text, element.from);
      if (parsed === null) return null;
      return {
        kind: "plugin",
        name: "pr-reference",
        attrs: { kind: parsed.kind, value: parsed.value },
        raw: text.slice(element.from, parsed.end),
      };
    },
  };
}
const PATH_DESTINATION_START = /^(?:\/|~\/|\.{1,2}\/|[A-Za-z]:[\\/]|file:\/\/)/u;

function spacedPathDestinationEnd(source: string, start: number): number {
  if (!PATH_DESTINATION_START.test(source.slice(start, start + 8))) return -1;
  let depth = 0;
  let sawSpace = false;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (character === "\\") {
      index += 1;
    } else if (character === "\n" || character === "\r" || character === "<" || character === ">") {
      return -1;
    } else if (character === " " || character === "\t") {
      const following = source[index + 1];
      if (following === '"' || following === "'") return -1;
      sawSpace = true;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      if (depth > 0) {
        depth -= 1;
      } else {
        const previous = source[index - 1];
        return sawSpace && previous !== " " && previous !== "\t" ? index : -1;
      }
    }
  }
  return -1;
}

function createSpacedPathLinkExtension(): InlineExtension {
  return {
    name: "spaced-path-link",
    isLiteralLinkLabel: isMarkdownFileLinkLabel,
    lezer: {
      parseInline: [
        {
          name: "SpacedPathLink",
          before: "LinkEnd",
          parse(context, next, position) {
            const localPosition = position - context.offset;
            if (next !== 93 || localPosition < 0 || context.text[localPosition + 1] !== "(") {
              return -1;
            }
            const destinationStart = localPosition + 2;
            const close = spacedPathDestinationEnd(context.text, destinationStart);
            if (close < 0) return -1;
            const index = Math.max(
              context.findOpeningDelimiter(InlineContext.linkStart) ?? -1,
              context.findOpeningDelimiter(InlineContext.imageStart) ?? -1,
            );
            const opener = index < 0 ? null : context.getDelimiterAt(index);
            if (opener === null) return -1;
            const content = context.takeContent(index);
            const end = context.offset + close + 1;
            const type = opener.type === InlineContext.imageStart ? "Image" : "Link";
            return context.addElement(
              context.elt(type, opener.from, end, [
                context.elt("LinkMark", opener.from, opener.to),
                ...content,
                context.elt("LinkMark", position, position + 1),
                context.elt("LinkMark", position + 1, position + 2),
                context.elt("URL", context.offset + destinationStart, context.offset + close),
                context.elt("LinkMark", end - 1, end),
              ]),
            );
          },
        },
      ],
    },
    toInline: () => null,
  };
}

function templatePresentationAttrs(
  template: CodexArtifactTemplate,
): Readonly<Record<string, string>> {
  return {
    artifact_kind: template.artifactKind,
    display_name: template.displayName,
    ...(template.galleryKind === undefined ? {} : { gallery_kind: template.galleryKind }),
    skill_directory: template.skillDirectory,
    skill_name: template.skillName,
  };
}

function containsFileCitationNode(nodes: readonly InlineNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === "plugin" && node.name === "file-citation") return true;
    if (
      "children" in node &&
      node.children !== undefined &&
      containsFileCitationNode(node.children)
    ) {
      return true;
    }
  }
  return false;
}

function templateFromBlock(block: Block): CodexArtifactTemplate | null {
  if (block.type !== "paragraph") return null;
  const source = block.payload.raw.trim();
  const indentation = source.match(/^ {0,3}/u)?.[0].length ?? 0;
  const parsed = parseArtifactTemplateDirective(source, indentation);
  if (parsed === null || source.slice(parsed.end).trim().length > 0) return null;
  return resolveCodexArtifactTemplate(parsed.attributes);
}

function createArtifactTemplatePlugin(): DocumentPlugin {
  return {
    name: "codex-artifact-template",
    process(context) {
      for (const block of context.blocks) {
        if (
          block.type === "paragraph" &&
          block.payload.inline !== undefined &&
          containsFileCitationNode(block.payload.inline) &&
          block.payload.meta !== undefined
        ) {
          delete block.payload.meta.mixedSegments;
          delete block.payload.meta.mixedHtmlTrees;
        }
        const template = templateFromBlock(block);
        if (template === null) continue;
        block.type = "mdx";
        block.payload.inline = [];
        const meta = { ...block.payload.meta };
        delete meta.mixedSegments;
        delete meta.mixedHtmlTrees;
        delete meta.paragraph;
        delete meta.linkReferences;
        block.payload.meta = {
          ...meta,
          presentation: {
            name: "artifact-template",
            attrs: templatePresentationAttrs(template),
          },
        };
      }
    },
  };
}
export function createKmMarkdownExtensions(): EngineExtensions {
  return {
    inline: [
      createFileCitationExtension(),
      createPullRequestReferenceExtension(),
      createModelMentionExtension(),
      createSpacedPathLinkExtension(),
    ],
    documentPlugins: [createArtifactTemplatePlugin()],
  };
}
