import { memo, type MouseEvent as ReactMouseEvent } from "react";
import type { RootContent } from "hast";
import { cn } from "../lib/utils";
import { ExpandedImageDialog } from "./chat/ExpandedImageDialog";
import {
  ChatMarkdownRendererContext,
  useChatMarkdownState,
  type ChatMarkdownProps,
} from "./markdown/markdownContext";
import { MarkdownHost } from "./markdown/MarkdownHost";
import { wordsHast } from "../markdown/wordsHast";
import type { MarkdownExtensions } from "../markdown/wordsHast";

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

  return (
    <div
      ref={markdownRef}
      className={cn(
        "chat-markdown w-full min-w-0 text-sm leading-relaxed text-foreground/[calc(80%+var(--appearance-contrast-boost)/5)] [overflow-wrap:anywhere] [word-break:break-word]",
        className,
      )}
      data-t3-part="markdown"
      data-markdown-inline={inline ? "" : undefined}
      data-streaming={componentState.isStreaming ? "" : undefined}
      onCopy={handleCopy}
      onClick={selectMarkdownLineOnTripleClick}
    >
      <ChatMarkdownRendererContext value={componentState}>
        <MarkdownHost
          text={renderedText}
          isStreaming={componentState.isStreaming}
          lineBreaks={lineBreaks}
          parseRawHtml={
            extensions?.inert === true || extensions?.preview !== undefined ? false : parseRawHtml
          }
          streamWordFade={streamWordFade}
          pullRequestRepositoryUrl={props.pullRequestRepositoryUrl ?? null}
          skillNames={skillNames}
          urlTransform={markdownUrlTransform}
          mathEnabled={!extensions?.userMessage}
        />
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
