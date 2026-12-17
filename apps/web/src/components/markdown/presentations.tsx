import { defaultUrlTransform } from "@stream-mdx/core";
import type {
  HtmlNodeViewProps,
  InlineNodeViewProps,
  NodePresentations,
  NodeViewProps,
} from "@stream-mdx/react";
import {
  inlineNodesToPlainText,
  MarkdownAnchor,
  MarkdownFileCitationPresentation,
  MarkdownPrReferencePresentation,
} from "./MarkdownLinks";
import { MarkdownCodeBlockPresentation, MarkdownInlineCodePresentation } from "./MarkdownCode";
import { MarkdownDetailsPresentation } from "./MarkdownDetails";
import { MarkdownMathPresentation } from "./MarkdownMath";
import { MarkdownImage, MarkdownLinkContext } from "./MarkdownMedia";
import { Children, createContext, isValidElement, use, type ComponentType } from "react";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { createMarkdownRenderer } from "../chat/markdownRenderer";
import { ModelMentionChip } from "../chat/ModelMentionChip";
import { useRenderedAppearance } from "../../hooks/useTheme";
import {
  MarkdownArtifactTemplatePresentation,
  MarkdownBlockquotePresentation,
  MarkdownHeadingPresentation,
  MarkdownListItemPresentation,
  MarkdownParagraphPresentation,
  MarkdownSkillPresentation,
  MarkdownTaskCheckboxPresentation,
  orderedListPresentationProps,
} from "./MarkdownSemantics";
import { MarkdownTablePresentation } from "./MarkdownTable";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useChatMarkdownRendererState } from "./markdownContext";

function stringProperty(
  properties: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  const value = properties[name];
  return typeof value === "string" ? value : undefined;
}

function dimensionProperty(
  properties: Readonly<Record<string, unknown>>,
  name: string,
): string | number | undefined {
  const value = properties[name];
  return typeof value === "string" || typeof value === "number" ? value : undefined;
}

function MarkdownInlineLinkPresentation({ node, children }: InlineNodeViewProps) {
  const markdownState = useChatMarkdownRendererState();
  if (node.kind !== "link" || node.href === undefined) return children ?? null;
  return (
    <MarkdownAnchor
      href={node.href}
      title={node.title}
      markdownState={markdownState}
      sourceRange={node.sourceRange}
      plainText={inlineNodesToPlainText(node.children)}
    >
      {children}
    </MarkdownAnchor>
  );
}

function MarkdownHtmlAnchorPresentation({ properties, children, metadata }: HtmlNodeViewProps) {
  const markdownState = useChatMarkdownRendererState();
  const href = stringProperty(properties, "href");
  if (href === undefined) {
    const title = stringProperty(properties, "title");
    const anchor = (
      <a
        className={stringProperty(properties, "className")}
        id={stringProperty(properties, "id")}
        aria-label={stringProperty(properties, "aria-label")}
      >
        {children}
      </a>
    );
    return title ? (
      <Tooltip>
        <TooltipTrigger render={anchor} />
        <TooltipPopup side="top">{title}</TooltipPopup>
      </Tooltip>
    ) : (
      anchor
    );
  }
  return (
    <MarkdownAnchor
      href={href}
      title={stringProperty(properties, "title")}
      className={stringProperty(properties, "className")}
      id={stringProperty(properties, "id")}
      aria-label={stringProperty(properties, "aria-label")}
      markdownState={markdownState}
      sourceRange={metadata.sourceRange}
    >
      {children}
    </MarkdownAnchor>
  );
}

function MarkdownInlineImagePresentation({ node, context }: InlineNodeViewProps) {
  const markdownState = useChatMarkdownRendererState();
  if (node.kind !== "image") return null;
  const imageProps = {
    ...(node.alt === undefined ? {} : { alt: node.alt }),
    ...(node.title === undefined ? {} : { title: node.title }),
  };
  return (
    <MarkdownImage
      src={node.src}
      {...imageProps}
      isStandalone={context?.isStandalone === true}
      markdownState={markdownState}
    />
  );
}

const PictureSource = createContext<string | undefined>(undefined);

function MarkdownPicture({ children }: HtmlNodeViewProps) {
  const theme = useRenderedAppearance();
  let src: string | undefined;
  const images = [];
  for (const child of Children.toArray(children)) {
    if (!isValidElement<{ media?: string; srcSet?: string }>(child) || child.type !== "source") {
      images.push(child);
      continue;
    }
    const { media, srcSet } = child.props;
    const scheme = /^\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)\s*$/iu.exec(
      media ?? "",
    )?.[1];
    if (src === undefined && scheme?.toLowerCase() === theme) {
      src = srcSet?.trim().split(/\s+/u)[0]?.replace(/,+$/u, "");
    }
  }
  return <PictureSource value={src}>{images}</PictureSource>;
}

function MarkdownModelMention({ node }: InlineNodeViewProps) {
  const { environmentId } = useChatMarkdownRendererState();
  const insideLink = use(MarkdownLinkContext);
  if (node.kind !== "plugin") return null;
  const { instanceId, model } = node.attrs;
  if (insideLink || !instanceId || !model) return node.raw;
  return (
    <ModelMentionChip
      environmentId={environmentId}
      instanceId={instanceId}
      model={model}
      source={node.raw}
    />
  );
}

function MarkdownHtmlImagePresentation({ properties, context }: HtmlNodeViewProps) {
  const markdownState = useChatMarkdownRendererState();
  const src = use(PictureSource) ?? stringProperty(properties, "src");
  const title = stringProperty(properties, "title");
  const alt = stringProperty(properties, "alt");
  const width = dimensionProperty(properties, "width");
  const height = dimensionProperty(properties, "height");
  const className = stringProperty(properties, "className");
  const id = stringProperty(properties, "id");
  const align = stringProperty(properties, "align");
  const imageProps = {
    ...(src === undefined ? {} : { src }),
    ...(title === undefined ? {} : { title }),
    ...(alt === undefined ? {} : { alt }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(className === undefined ? {} : { className }),
    ...(id === undefined ? {} : { id }),
    ...(align === undefined ? {} : { align }),
  };
  return (
    <MarkdownImage
      {...imageProps}
      isStandalone={context?.isStandalone === true}
      markdownState={markdownState}
    />
  );
}

// A failed presentation must not replace the other blocks or invoke the same failing widget again.
const recoveryRenderer = createMarkdownRenderer({
  markdown: {
    math: false,
    breaks: false,
    escapeHtml: true,
    insights: false,
    extensions: { inert: true },
  },
  components: {},
  urlTransform: (url) => defaultUrlTransform(url) ?? "",
});

type BlockSource = Pick<NodeViewProps, "metadata" | "actions">;

function RecoveredBlock({ metadata, actions }: BlockSource) {
  const { text } = useChatMarkdownRendererState();
  const range = metadata.sourceRange;
  const source = range ? text.slice(range.from, range.to) : actions.readSource();
  const block = recoveryRenderer.parse(source, range?.from);
  return <div data-markdown-recovered-block="">{recoveryRenderer.element(block)}</div>;
}

function BlockBoundary({ metadata, actions, children }: NodeViewProps) {
  return (
    <RenderErrorBoundary
      resetKeys={[metadata.id, actions]}
      fallback={<RecoveredBlock metadata={metadata} actions={actions} />}
    >
      {children}
    </RenderErrorBoundary>
  );
}

function isolateBlock<Props extends NodeViewProps>(Presentation: ComponentType<Props>) {
  return function IsolatedBlock(props: Props) {
    return (
      <BlockBoundary metadata={props.metadata} actions={props.actions}>
        <Presentation {...props} />
      </BlockBoundary>
    );
  };
}

export const CHAT_MARKDOWN_PRESENTATIONS: NodePresentations = {
  heading: { wrapper: isolateBlock(MarkdownHeadingPresentation) },
  paragraph: { wrapper: isolateBlock(MarkdownParagraphPresentation) },
  list: { props: orderedListPresentationProps, wrapper: BlockBoundary },
  html: { wrapper: BlockBoundary },
  "list-item": { wrapper: MarkdownListItemPresentation },
  "list-item-ordered": { wrapper: MarkdownListItemPresentation },
  "list-item-unordered": { wrapper: MarkdownListItemPresentation },
  "task-checkbox": { view: MarkdownTaskCheckboxPresentation },
  blockquote: { wrapper: isolateBlock(MarkdownBlockquotePresentation) },
  callout: { wrapper: isolateBlock(MarkdownBlockquotePresentation) },
  code: { wrapper: isolateBlock(MarkdownCodeBlockPresentation) },
  table: { wrapper: isolateBlock(MarkdownTablePresentation) },
  "html:table": { wrapper: isolateBlock(MarkdownTablePresentation) },
  "inline:link": { view: MarkdownInlineLinkPresentation },
  "html:a": { view: MarkdownHtmlAnchorPresentation },
  "inline:code": { view: MarkdownInlineCodePresentation },
  "inline:image": { view: MarkdownInlineImagePresentation },
  "html:img": { view: MarkdownHtmlImagePresentation },
  "html:picture": { view: MarkdownPicture },
  "extension:model-mention": { view: MarkdownModelMention },
  "html:details": { view: MarkdownDetailsPresentation },
  "html:summary": { props: { "data-markdown-summary": "" } },
  "inline:math": { view: MarkdownMathPresentation },
  "extension:skill": { view: MarkdownSkillPresentation },
  "extension:pr-reference": { view: MarkdownPrReferencePresentation },
  "extension:file-citation": { view: MarkdownFileCitationPresentation },
  "block-extension:artifact-template": { view: isolateBlock(MarkdownArtifactTemplatePresentation) },
};
