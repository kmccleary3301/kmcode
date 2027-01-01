import {
  Children,
  createContext,
  isValidElement,
  memo,
  use,
  useEffectEvent,
  useLayoutEffect,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { RootContent } from "hast";
import type { Components } from "hast-util-to-jsx-runtime";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { chatMarkdownImageSource } from "@t3tools/shared/markdownHast";
import { useRenderedAppearance } from "../hooks/useTheme";
import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { createMarkdownRenderer } from "./chat/markdownRenderer";
import { MarkdownCodeBlockFrame, MarkdownInlineCode } from "./markdown/MarkdownCode";
import { MarkdownAnchor, nodeToPlainText } from "./markdown/MarkdownLinks";
import { MarkdownImage } from "./markdown/MarkdownMedia";
import { orderedListGutterStyle } from "./markdown/MarkdownSemantics";
import { cn } from "../lib/utils";
import { ExpandedImageDialog } from "./chat/ExpandedImageDialog";
import {
  ChatMarkdownRendererContext,
  useChatMarkdownState,
  useChatMarkdownRendererState,
  type ChatMarkdownProps,
} from "./markdown/markdownContext";
import { MarkdownHost } from "./markdown/MarkdownHost";
import { wordsHast } from "../markdown/wordsHast";
import type { MarkdownExtensions, WordsHastOptions } from "../markdown/wordsHast";

const CodeBlockContext = createContext(false);

const documentComponents: Partial<Components> = {
  // A path looks the same here as in the renderer that takes over from this one.
  code: function DocumentInlineCode({ node: _node, children, ...props }) {
    const text = nodeToPlainText(children);
    return use(CodeBlockContext) ? (
      <code {...props}>{children}</code>
    ) : (
      <MarkdownInlineCode text={text}>{children}</MarkdownInlineCode>
    );
  },
  a: function DocumentLink({ node, children, ...props }) {
    const state = useChatMarkdownRendererState();
    if (
      node?.properties.dataFootnoteRef !== undefined ||
      node?.properties.dataFootnoteBackref !== undefined
    ) {
      return <a {...props}>{children}</a>;
    }
    return (
      <MarkdownAnchor {...props} markdownState={state}>
        {children}
      </MarkdownAnchor>
    );
  },
  img: function DocumentImage({ node, alt, title, width, height }) {
    const state = useChatMarkdownRendererState();
    const image = chatMarkdownImageSource(node?.properties, useRenderedAppearance());
    return (
      <MarkdownImage
        markdownState={state}
        src={image?.authoredSrc ?? ""}
        alt={alt ?? ""}
        {...(title === undefined ? {} : { title })}
        {...(width === undefined ? {} : { width })}
        {...(height === undefined ? {} : { height })}
        isStandalone={node?.properties.dataStandalone === true}
      />
    );
  },
  ol: function DocumentOrderedList({ node, ...props }) {
    const items = (node?.children ?? []).filter(
      (child: RootContent) => child.type === "element" && child.tagName === "li",
    );
    return <ol {...props} style={orderedListGutterStyle(props.start ?? 1, items.length)} />;
  },
  table: function DocumentTable({ node: _node, ...props }) {
    return (
      <div className="chat-markdown-table-container overflow-x-auto">
        <table {...props} />
      </div>
    );
  },
  pre: function DocumentCode({ node, children, ...props }) {
    const code = node?.children[0];
    const classes = code?.type === "element" ? code.properties.className : undefined;
    const language = Array.isArray(classes)
      ? classes.find((name) => typeof name === "string" && name.startsWith("language-"))
      : undefined;
    const { resolvedTheme } = useChatMarkdownRendererState();
    const content = <CodeBlockContext value>{children}</CodeBlockContext>;
    if (typeof language !== "string") return <pre {...props}>{content}</pre>;
    // Framed like the finished block, which takes its place without a step.
    return (
      <MarkdownCodeBlockFrame language={language.slice(9)} fenceTitle={null} theme={resolvedTheme}>
        <pre {...props} className="chat-markdown-code-source" data-language={language.slice(9)}>
          {content}
        </pre>
      </MarkdownCodeBlockFrame>
    );
  },
};

function PlainBlock({ children }: { children: ReactNode }) {
  return <div className="whitespace-pre-wrap">{nodeToPlainText(children)}</div>;
}

// Parse once for document-wide references. A broken presentation can only replace its own block.
function MarkdownDocument({
  text,
  markdown,
  urlTransform,
}: {
  text: string;
  markdown: WordsHastOptions;
  urlTransform: (href: string) => string;
}) {
  const renderer = createMarkdownRenderer({
    markdown,
    components: documentComponents,
    urlTransform,
  });
  const document = renderer.element(renderer.parse(text));
  const blocks = isValidElement<{ children: ReactNode }>(document)
    ? document.props.children
    : document;
  return (
    <div
      className="markdown-renderer markdown-v2-output"
      data-markdown-document=""
      style={{ contain: "content" }}
    >
      {Children.map(blocks, (block) =>
        isValidElement(block) ? (
          <RenderErrorBoundary resetKeys={[block]} fallback={<PlainBlock>{block}</PlainBlock>}>
            {block}
          </RenderErrorBoundary>
        ) : (
          block
        ),
      )}
    </div>
  );
}

function previewMathSource(copy: string): string {
  const display = /^\\\[\n?([\s\S]*?)\n?\\\](?:\n\n)?$/u.exec(copy);
  return display?.[1] === undefined ? copy : `\\(${display[1]}\\)`;
}

function previewNodeSource(node: RootContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  const mathCopy = node.properties.dataMarkdownCopy;
  if (node.properties.dataMarkdownMath !== undefined && typeof mathCopy === "string") {
    return previewMathSource(mathCopy);
  }
  return node.children.map(previewNodeSource).join("");
}

function previewMarkdownSource(
  text: string,
  lineBreaks: boolean,
  extensions: MarkdownExtensions | undefined,
): string {
  const preview = extensions?.preview;
  if (preview === undefined || extensions === undefined) return text;
  const tree = wordsHast(text, {
    math: !extensions.userMessage,
    breaks: lineBreaks,
    escapeHtml: preview.html === "text",
    insights: false,
    extensions,
  });
  return tree.children.map(previewNodeSource).join("");
}
function selectMarkdownLineOnTripleClick(event: ReactMouseEvent<HTMLDivElement>) {
  if (event.detail !== 3 || !(event.target instanceof Element)) return;
  const paragraph = event.target.closest("p");
  if (!paragraph || !event.currentTarget.contains(paragraph)) return;
  const selection = paragraph.ownerDocument.getSelection();
  if (!selection) return;
  const range = paragraph.ownerDocument.createRange();
  range.selectNodeContents(paragraph);
  selection.removeAllRanges();
  selection.addRange(range);
}

function ChatMarkdown({
  text,
  className,
  lineBreaks = false,
  parseRawHtml = true,
  streamWordFade = false,
  inline = false,
  extensions,
  onDrawn,
  ...props
}: ChatMarkdownProps) {
  const {
    componentState,
    handleCopy,
    markdownRef,
    markdownUrlTransform,
    localMediaPreview,
    setLocalMediaPreview,
  } = useChatMarkdownState({ text, extensions, ...props });
  const skillNames = componentState.skills.map((skill) => skill.name);
  const renderedText = previewMarkdownSource(text, lineBreaks, extensions);
  const allowHtml = parseRawHtml && !extensions?.inert && extensions?.preview === undefined;
  const document = (
    <MarkdownDocument
      text={text}
      markdown={{
        math: !extensions?.userMessage,
        breaks: lineBreaks,
        escapeHtml: !parseRawHtml,
        insights: false,
        extensions: extensions ?? {},
      }}
      urlTransform={markdownUrlTransform}
    />
  );
  // File chunks seed footnote numbering across documents. StreamMDX only renders inline definitions.
  const hasFootnotes =
    extensions?.footnotes !== undefined ||
    (text.includes("[^") && /^\s*\[\^[^\]\n]+\]:/mu.test(text));
  // Replacing the document after first paint would unmount open context chip dialogs.
  const hasContextChips =
    props.renderContextReference !== undefined &&
    text.includes("](t3-context:") &&
    collectComposerContextReferences(text).length > 0;

  const { isStreaming } = componentState;
  const drawsWhole = hasFootnotes || hasContextChips;
  const reportDrawn = useEffectEvent(() => onDrawn?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reports the commit that drew the finished text.
  useLayoutEffect(() => {
    if (drawsWhole && !isStreaming) reportDrawn();
  }, [drawsWhole, isStreaming]);

  return (
    <div
      ref={markdownRef}
      className={cn(
        "chat-markdown w-full min-w-0 text-sm leading-relaxed text-foreground/[calc(80%+var(--appearance-contrast-boost)/5)] [overflow-wrap:anywhere] [word-break:break-word]",
        className,
      )}
      data-t3-part="markdown"
      data-markdown-inline={inline ? "" : undefined}
      data-streaming={isStreaming ? "" : undefined}
      data-revealing={streamWordFade && isStreaming ? "" : undefined}
      onCopy={handleCopy}
      onClick={selectMarkdownLineOnTripleClick}
    >
      <ChatMarkdownRendererContext value={componentState}>
        {drawsWhole ? (
          document
        ) : (
          <MarkdownHost
            fallback={document}
            text={renderedText}
            isStreaming={isStreaming}
            onDrawn={reportDrawn}
            lineBreaks={lineBreaks}
            parseRawHtml={allowHtml}
            widgets={allowHtml && !inline && !extensions?.userMessage}
            streamWordFade={streamWordFade}
            pullRequestRepositoryUrl={props.pullRequestRepositoryUrl ?? null}
            skillNames={skillNames}
            urlTransform={markdownUrlTransform}
            mathEnabled={!extensions?.userMessage}
          />
        )}
      </ChatMarkdownRendererContext>
      {localMediaPreview ? (
        <ExpandedImageDialog
          preview={localMediaPreview}
          onClose={() => setLocalMediaPreview(null)}
        />
      ) : null}
    </div>
  );
}

export default memo(ChatMarkdown);
