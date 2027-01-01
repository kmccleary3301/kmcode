import { inlineCodeFilePathCandidate } from "@t3tools/shared/markdownLinks";
import { isWindowsDrivePath } from "@t3tools/shared/path";
import { CodeIcon, EyeIcon, Maximize2Icon, PlayIcon, WrapTextIcon } from "lucide-react";
import { Check, Copy } from "lucide";
import React, { Suspense, use, useEffect, useRef, useState, type ReactNode } from "react";
import { SuspenseShikiCodeBlock } from "../chat/MarkdownCodeBlock";
import { highlighterLanguageOf } from "../chat/MarkdownCodeBlock.logic";
import { useGT } from "gt-react";
import type { InlineNodeViewProps, NodeViewProps } from "@stream-mdx/react";
import { resolveInlineCodeFileLinkMeta } from "../../markdown-links";
import { useClientSettings } from "../../hooks/useSettings";
import { useCodeThemeOverride } from "../../hooks/useCodeThemeOverride";
import { cn } from "../../lib/utils";
import ChatMarkdownStream from "../ChatMarkdownStream";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { SvgGraphic, standaloneSvgImageUrl } from "../chat/SvgGraphic";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { MorphIcon } from "../MorphIcon";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { MarkdownLinkContext } from "./MarkdownMedia";
import { useChatMarkdownRendererState, type ChatMarkdownComponentState } from "./markdownContext";

const FENCE_TITLE_ATTR_REGEX = /(?:^|\s)(?:title|file(?:name)?)=(?:"([^"]+)"|'([^']+)'|(\S+))/iu;
const FENCE_FILENAME_TOKEN_REGEX = /^[\w@][\w@./-]*\.[A-Za-z0-9]+$/u;

function extractFenceTitle(meta: string): string | null {
  const attrMatch = FENCE_TITLE_ATTR_REGEX.exec(meta);
  const attrTitle = attrMatch?.[1] ?? attrMatch?.[2] ?? attrMatch?.[3];
  if (attrTitle) return attrTitle;
  return meta.split(/\s+/u).find((candidate) => FENCE_FILENAME_TOKEN_REGEX.test(candidate)) ?? null;
}

interface FenceSource {
  readonly info: string;
  readonly isClosed: boolean;
  readonly isFenced: boolean;
  readonly rawSvg?: boolean;
  readonly body: string;
}

function parseOpeningContainerPrefix(prefix: string): {
  readonly quoteDepth: number;
  readonly indentColumns: number;
} {
  let quoteDepth = 0;
  let col = 0;
  let i = 0;
  while (i < prefix.length) {
    const ch = prefix[i]!;
    if (ch === ">") {
      quoteDepth += 1;
      col = 0;
      i += 1;
      if (prefix[i] === " ") {
        i += 1;
      } else if (prefix[i] === "\t") {
        col = 3;
        i += 1;
      }
    } else if (ch === "\t") {
      col += 4 - (col % 4);
      i += 1;
    } else {
      col += 1;
      i += 1;
    }
  }
  return { quoteDepth, indentColumns: col };
}

function stripFenceContainerPrefixLine(
  line: string,
  quoteDepth: number,
  indentColumns: number,
): string {
  let i = 0;
  let carrySpaces = 0;
  for (let q = 0; q < quoteDepth; q += 1) {
    let leadingSpaces = 0;
    let cursor = i;
    while (cursor < line.length && leadingSpaces < 3 && line[cursor] === " ") {
      leadingSpaces += 1;
      cursor += 1;
    }
    if (line[cursor] !== ">") break;
    i = cursor + 1;
    if (line[i] === " ") {
      i += 1;
    } else if (line[i] === "\t") {
      carrySpaces = 3;
      i += 1;
    }
  }

  let strippedColumns = 0;
  if (carrySpaces > 0) {
    const take = Math.min(carrySpaces, indentColumns);
    strippedColumns += take;
    carrySpaces -= take;
  }

  while (i < line.length && strippedColumns < indentColumns) {
    const ch = line[i]!;
    if (ch === " ") {
      strippedColumns += 1;
      i += 1;
    } else if (ch === "\t") {
      const nextCol = strippedColumns + (4 - (strippedColumns % 4));
      if (nextCol > indentColumns) {
        carrySpaces += nextCol - indentColumns;
        strippedColumns = indentColumns;
        i += 1;
        break;
      }
      strippedColumns = nextCol;
      i += 1;
    } else {
      break;
    }
  }

  return carrySpaces > 0 ? " ".repeat(carrySpaces) + line.slice(i) : line.slice(i);
}

function stripFenceContainerPrefix(
  body: string,
  quoteDepth: number,
  indentColumns: number,
): string {
  if (quoteDepth === 0 && indentColumns === 0) return body;
  if (body.length === 0) return body;
  let out = "";
  let pos = 0;
  while (pos < body.length) {
    const nl = body.indexOf("\n", pos);
    const hasLf = nl >= 0;
    const rawLineEnd = hasLf ? nl : body.length;
    const hasCr = rawLineEnd > pos && body[rawLineEnd - 1] === "\r";
    const lineEnd = hasCr ? rawLineEnd - 1 : rawLineEnd;
    const line = body.slice(pos, lineEnd);
    out += stripFenceContainerPrefixLine(line, quoteDepth, indentColumns);
    if (hasCr) out += "\r";
    if (hasLf) out += "\n";
    if (!hasLf) break;
    pos = nl + 1;
  }
  return out;
}

export function inspectFenceSource(source: string, openingLinePrefix = ""): FenceSource {
  if (/^\s*<svg(?:\s|>)/iu.test(source)) {
    return {
      info: "svg",
      isClosed: /<\/svg\s*>\s*$/iu.test(source),
      isFenced: false,
      rawSvg: true,
      body: source,
    };
  }
  const opening = /^((?:[ \t]*>[ \t]?)*[ \t]*)(`{3,}|~{3,})([^\r\n]*)/u.exec(source);
  if (!opening?.[2]) return { info: "", isClosed: false, isFenced: false, body: source };
  const { quoteDepth, indentColumns } = parseOpeningContainerPrefix(
    openingLinePrefix + (opening[1] ?? ""),
  );
  const fence = opening[2];
  const info = opening[3]?.trim() ?? "";
  const afterOpening = opening[0].length;
  const firstLineEnd = source.indexOf("\n", afterOpening);
  const bodyStart = firstLineEnd < 0 ? source.length : firstLineEnd + 1;
  const marker = fence[0] === "`" ? "`" : "~";
  const closingLine = new RegExp(
    `^[\\t ]*(?:>[\\t ]?)*[\\t ]*${marker}{${fence.length},}[\\t ]*$`,
    "u",
  );
  let lineStart = bodyStart;
  while (lineStart <= source.length) {
    const lineFeed = source.indexOf("\n", lineStart);
    const lineEnd = lineFeed < 0 ? source.length : lineFeed;
    const line = source.slice(lineStart, lineEnd).replace(/\r$/u, "");
    if (closingLine.test(line)) {
      return {
        info,
        isClosed: true,
        isFenced: true,
        body: stripFenceContainerPrefix(
          source.slice(bodyStart, lineStart),
          quoteDepth,
          indentColumns,
        ),
      };
    }
    if (lineFeed < 0) break;
    lineStart = lineFeed + 1;
  }
  return {
    info,
    isClosed: false,
    isFenced: true,
    body: stripFenceContainerPrefix(source.slice(bodyStart), quoteDepth, indentColumns),
  };
}

function fenceMeta(info: string): string {
  const language = /^\S+/u.exec(info)?.[0] ?? "";
  return info.slice(language.length).trim();
}

export function MarkdownInlineCodePresentation({ node, children }: InlineNodeViewProps) {
  if (node.kind !== "code") return children ?? null;
  return <MarkdownInlineCode text={node.text}>{children}</MarkdownInlineCode>;
}

export function MarkdownInlineCode({
  text: codeText,
  children,
}: {
  readonly text: string;
  readonly children?: React.ReactNode;
}) {
  const markdownState = useChatMarkdownRendererState();
  const { cwd, imageBaseDir, inlineCodeFileLinkMetaByText, fileLinkChip } = markdownState;
  const insideLink = use(MarkdownLinkContext);
  if (!insideLink) {
    const fileLinkMeta =
      inlineCodeFileLinkMetaByText.get(codeText.trim()) ??
      resolveInlineCodeFileLinkMeta(codeText, cwd, imageBaseDir ?? cwd);
    if (
      fileLinkMeta &&
      (markdownState.serverConfig?.environment.capabilities.windowsDrivePaths !== false ||
        !isWindowsDrivePath(fileLinkMeta.filePath))
    ) {
      return fileLinkChip(
        fileLinkMeta,
        `\`${codeText}\``,
        inlineCodeFilePathCandidate(codeText) ?? codeText.trim(),
      );
    }
  }
  return (
    <code
      data-inline-code=""
      data-t3-part="code"
      onDoubleClick={(e) => window.getSelection()?.selectAllChildren(e.currentTarget)}
    >
      {children ?? codeText}
    </code>
  );
}

export function MarkdownCodeBlockFrame({
  as: Wrapper = "div",
  language,
  fenceTitle,
  theme,
  wrapped = true,
  title,
  actions,
  headerProps,
  children,
}: {
  as?: React.ElementType;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  wrapped?: boolean;
  /** Replaces the language title, as the composer does with its language picker. */
  title?: React.ReactNode;
  actions?: React.ReactNode;
  headerProps?: React.HTMLAttributes<HTMLDivElement>;
  children: React.ReactNode;
}) {
  return (
    <Wrapper
      className="chat-markdown-codeblock group/code my-[0.65rem] overflow-hidden rounded-lg border border-border/70 bg-secondary leading-snug dark:border-transparent dark:bg-input/32"
      data-language={language}
      data-wrap={wrapped ? "true" : "false"}
      data-t3-surface="code-block"
      data-t3-part="code"
    >
      <div
        {...headerProps}
        className={cn(
          "chat-markdown-codeblock-header flex min-h-7 items-center justify-between gap-2 pt-1 pr-1.5 pb-0 pl-3.5 select-none",
          headerProps?.className,
        )}
      >
        {title ?? (
          <span className="inline-flex min-w-0 items-center gap-1.5 text-2xs" data-t3-part="label">
            <MarkdownCodeBlockTitleContent
              fenceTitle={fenceTitle}
              language={language}
              theme={theme}
            />
          </span>
        )}
        {actions}
      </div>
      {children}
    </Wrapper>
  );
}

function MarkdownCodeBlockTitleContent({
  fenceTitle,
  language,
  theme,
}: {
  fenceTitle: string | null;
  language: string;
  theme: "light" | "dark";
}) {
  if (!fenceTitle) return <span className="truncate">{language}</span>;
  return (
    <>
      <PierreEntryIcon pathValue={fenceTitle} kind="file" theme={theme} className="size-3.5" />
      <span className="truncate">{fenceTitle}</span>
    </>
  );
}

function MarkdownCodeBlock({
  code,
  language,
  fenceTitle,
  theme,
  onRunShellCommand,
  isStreaming,
  reportMarkdownActionFailure,
  leadingActions,
  canWrap = true,
  diagram = false,
  wrappedOverride,
  onWrappedChange,
  children,
}: {
  code: string;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  onRunShellCommand?: ((command: string) => void) | undefined;
  reportMarkdownActionFailure: ChatMarkdownComponentState["reportMarkdownActionFailure"];
  isStreaming: boolean;
  leadingActions?: ReactNode;
  canWrap?: boolean;
  diagram?: boolean;
  wrappedOverride?: boolean | undefined;
  onWrappedChange?: ((wrapped: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const defaultWrapped = useClientSettings((settings) => settings.wordWrap);
  const [localWrapOverride, setLocalWrapOverride] = useState<boolean | null>(null);
  const wrapped = wrappedOverride ?? localWrapOverride ?? defaultWrapped;
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gt = useGT();
  const wrapLabel = wrapped ? gt`Disable line wrap` : gt`Wrap lines`;
  const copyLabel = copied ? gt`Copied` : gt`Copy code`;
  const commandSource = code.endsWith("\r\n") ? `${code.slice(0, -2)}\n` : code;
  const command = commandSource.trim();
  const canRun =
    onRunShellCommand !== undefined &&
    !isStreaming &&
    /^(?:sh|bash|zsh|fish|shell|powershell|pwsh)$/u.test(language) &&
    commandSource.endsWith("\n") &&
    command.length > 0 &&
    !command.endsWith("\\") &&
    !/[\p{Cc}\p{Cf}]/u.test(commandSource.slice(0, -1));

  const handleCopy = () => {
    if (typeof navigator === "undefined" || navigator.clipboard == null) return;
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
        setCopied(true);
        copiedTimerRef.current = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 1200);
      })
      .catch((cause) => {
        reportMarkdownActionFailure(
          { operation: "copy-code-block", language, ...(fenceTitle ? { fenceTitle } : {}) },
          cause,
        );
      });
  };

  // Clears the outstanding clipboard feedback timer when this code block unmounts.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the timer resource from updating React state after unmount.
  useEffect(
    () => () => {
      clearTimeout(copiedTimerRef.current ?? undefined);
    },
    [],
  );

  const copyButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            onClick={handleCopy}
            aria-label={copyLabel}
          />
        }
      >
        <MorphIcon aria-hidden className="size-3" icon={copied ? Check : Copy} />
      </TooltipTrigger>
      <TooltipPopup side="top">{copyLabel}</TooltipPopup>
    </Tooltip>
  );

  if (diagram) {
    return (
      <div className="my-[0.65rem]" data-language={language}>
        {children}
        <div className="mt-0.5 flex items-center justify-between select-none">
          {leadingActions}
          {copyButton}
        </div>
      </div>
    );
  }

  return (
    <MarkdownCodeBlockFrame
      language={language}
      fenceTitle={fenceTitle}
      theme={theme}
      wrapped={wrapped}
      actions={
        <span
          className="flex items-center gap-0.5 transition-opacity duration-150 group-focus-within/code:opacity-100 group-hover/code:opacity-100 [@media(hover:hover)]:opacity-0"
          role="toolbar"
          aria-label={gt`Code block actions`}
        >
          {leadingActions}
          {canWrap ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant={wrapped ? "secondary" : "ghost-muted"}
                    size="icon-xs"
                    aria-pressed={wrapped}
                    onClick={() => {
                      const nextWrapped = !wrapped;
                      if (onWrappedChange) {
                        onWrappedChange(nextWrapped);
                      } else {
                        setLocalWrapOverride(nextWrapped);
                      }
                    }}
                    aria-label={wrapLabel}
                  />
                }
              >
                <WrapTextIcon className="size-3" />
              </TooltipTrigger>
              <TooltipPopup side="top">{wrapLabel}</TooltipPopup>
            </Tooltip>
          ) : null}
          {canRun ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    onClick={() => onRunShellCommand(command)}
                    aria-label={gt`Run in terminal`}
                  />
                }
              >
                <PlayIcon className="size-3" />
              </TooltipTrigger>
              <TooltipPopup side="top">{gt`Run in terminal`}</TooltipPopup>
            </Tooltip>
          ) : null}
          {copyButton}
        </span>
      }
    >
      {children}
    </MarkdownCodeBlockFrame>
  );
}

function plainCodeBody(code: string) {
  return (
    <pre className="chat-markdown-code-source" data-t3-part="code">
      <code>{code}</code>
    </pre>
  );
}

function MarkdownFencePreviewCodeBlock({
  code,
  language,
  fenceTitle,
  theme,
  isStreaming,
  markdownState,
  wrappedOverride,
  onWrappedChange,
  children,
}: {
  code: string;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  isStreaming: boolean;
  markdownState: ChatMarkdownComponentState;
  wrappedOverride?: boolean | undefined;
  onWrappedChange?: ((wrapped: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const [showPreview, setShowPreview] = useState(false);
  const gt = useGT();
  const toggleLabel = showPreview ? gt`Show code` : gt`Preview Markdown`;
  return (
    <MarkdownCodeBlock
      code={code}
      language={language}
      fenceTitle={fenceTitle}
      theme={theme}
      isStreaming={isStreaming}
      wrappedOverride={wrappedOverride}
      onWrappedChange={onWrappedChange}
      reportMarkdownActionFailure={markdownState.reportMarkdownActionFailure}
      canWrap={!showPreview}
      leadingActions={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant={showPreview ? "secondary" : "ghost-muted"}
                size="icon-xs"
                aria-label={toggleLabel}
                aria-pressed={showPreview}
                onClick={() => setShowPreview((value) => !value)}
              />
            }
          >
            {showPreview ? <CodeIcon className="size-3" /> : <EyeIcon className="size-3" />}
          </TooltipTrigger>
          <TooltipPopup side="top">{toggleLabel}</TooltipPopup>
        </Tooltip>
      }
    >
      {showPreview ? (
        <div className="px-3 pb-3">
          <ChatMarkdownStream
            text={code}
            cwd={markdownState.cwd}
            threadRef={markdownState.threadRef}
            skills={markdownState.skills}
            onUseArtifactTemplate={markdownState.onUseArtifactTemplate}
            onRunShellCommand={markdownState.onRunShellCommand}
            imageBaseDir={markdownState.imageBaseDir}
            onImageExpand={markdownState.expandMedia}
            pullRequestRepositoryUrl={markdownState.pullRequestRepositoryUrl}
            renderContextReference={markdownState.renderContextReference}
            sourceControlMedia={markdownState.sourceControlMedia}
            sourceControlMediaRepository={markdownState.sourceControlMediaRepository}
            headingLevelOffset={markdownState.headingLevelOffset}
          />
        </div>
      ) : (
        children
      )}
    </MarkdownCodeBlock>
  );
}

export function MarkdownCodeBlockPresentation({ children, metadata }: NodeViewProps) {
  const [showCode, setShowCode] = useState(false);
  const diagramRef = useRef<HTMLDivElement>(null);
  const gt = useGT();
  const state = useChatMarkdownRendererState();
  const codeBlockTheme = useCodeThemeOverride()?.themeType ?? state.resolvedTheme;
  const sourceRange = metadata.sourceRange;
  const codeSourceOffset = sourceRange?.from;
  const wrappedOverride =
    codeSourceOffset === undefined ? undefined : state.codeWrapOverrides.get(codeSourceOffset);
  const onWrappedChange =
    codeSourceOffset === undefined
      ? undefined
      : (wrapped: boolean) => state.setCodeWrapOverride(codeSourceOffset, wrapped);
  const openingLineStart = sourceRange ? state.text.lastIndexOf("\n", sourceRange.from - 1) + 1 : 0;
  const openingLinePrefix = sourceRange ? state.text.slice(openingLineStart, sourceRange.from) : "";
  const authoredSource = sourceRange ? state.text.slice(sourceRange.from, sourceRange.to) : "";
  const fullSource = sourceRange ? state.text.slice(sourceRange.from) : state.text;
  const rangedFence = inspectFenceSource(authoredSource, openingLinePrefix);
  const tailFence = inspectFenceSource(fullSource, openingLinePrefix);
  // Raw SVG ends at the block range. The tail can also contain later prose or graphics.
  const fence =
    rangedFence.rawSvg || (!tailFence.isFenced && rangedFence.isFenced) ? rangedFence : tailFence;
  const code = fence.isFenced || fence.rawSvg ? fence.body : authoredSource || fullSource;
  const infoLanguage = /^\S+/u.exec(fence.info)?.[0];
  const language = metadata.language ?? infoLanguage ?? "text";
  const fenceTitle = extractFenceTitle(fenceMeta(fence.info));
  if (
    state.previewMarkdownFences &&
    !state.isStreaming &&
    fence.isClosed &&
    /^(?:markdown|md)$/iu.test(language)
  ) {
    return (
      <MarkdownFencePreviewCodeBlock
        code={code.replace(/\r?\n$/u, "")}
        language={language}
        fenceTitle={fenceTitle}
        theme={codeBlockTheme}
        isStreaming={state.isStreaming}
        markdownState={state}
        wrappedOverride={wrappedOverride}
        onWrappedChange={onWrappedChange}
      >
        {children}
      </MarkdownFencePreviewCodeBlock>
    );
  }

  const svg = fence.rawSvg || language.toLowerCase() === "svg";
  if (svg || language.toLowerCase() === "mermaid") {
    const canPreview = fence.isClosed && (!svg || (!state.isStreaming && code.trim().length > 0));
    const showDiagram = canPreview && !showCode;
    const toggleLabel = showCode ? (svg ? gt`Show graphic` : gt`Show diagram`) : gt`Show code`;
    const expand = (src: string) =>
      state.expandMedia({
        images: [{ src, name: svg ? gt`SVG graphic` : gt`Mermaid diagram` }],
        index: 0,
      });
    const sourceBody = svg && !fence.rawSvg && canPreview ? children : plainCodeBody(code);
    const codeBody = !showDiagram ? (
      sourceBody
    ) : svg ? (
      <div data-markdown-copy={authoredSource}>
        <RenderErrorBoundary resetKeys={[code]} fallback={sourceBody}>
          <SvgGraphic source={code} onExpand={expand} />
        </RenderErrorBoundary>
      </div>
    ) : (
      <div
        ref={diagramRef}
        className="chat-markdown-mermaid"
        data-markdown-mermaid=""
        data-markdown-copy={authoredSource}
      >
        {children}
      </div>
    );
    return (
      <MarkdownCodeBlock
        code={code}
        language={language}
        fenceTitle={fenceTitle}
        theme={codeBlockTheme}
        onRunShellCommand={fence.isClosed ? state.onRunShellCommand : undefined}
        reportMarkdownActionFailure={state.reportMarkdownActionFailure}
        isStreaming={state.isStreaming}
        wrappedOverride={wrappedOverride}
        onWrappedChange={onWrappedChange}
        diagram={!svg || showDiagram}
        canWrap={!showDiagram}
        leadingActions={
          canPreview ? (
            <>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost-muted"
                      size="icon-xs"
                      onClick={() => setShowCode((value) => !value)}
                      aria-label={toggleLabel}
                    />
                  }
                >
                  <CodeIcon className="size-3" />
                </TooltipTrigger>
                <TooltipPopup side="top">{toggleLabel}</TooltipPopup>
              </Tooltip>
              {!svg && showDiagram ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost-muted"
                        size="icon-xs"
                        onClick={() => {
                          const diagram = diagramRef.current?.querySelector(
                            ".stream-mdx-mermaid-diagram svg",
                          );
                          if (diagram)
                            expand(
                              standaloneSvgImageUrl(new XMLSerializer().serializeToString(diagram)),
                            );
                        }}
                        aria-label={gt`Expand diagram`}
                      />
                    }
                  >
                    <Maximize2Icon className="size-3" />
                  </TooltipTrigger>
                  <TooltipPopup side="top">{gt`Expand diagram`}</TooltipPopup>
                </Tooltip>
              ) : null}
            </>
          ) : null
        }
      >
        {codeBody}
      </MarkdownCodeBlock>
    );
  }

  return (
    <MarkdownCodeBlock
      code={code}
      language={language}
      fenceTitle={fenceTitle}
      theme={codeBlockTheme}
      onRunShellCommand={fence.isClosed ? state.onRunShellCommand : undefined}
      reportMarkdownActionFailure={state.reportMarkdownActionFailure}
      isStreaming={state.isStreaming}
      wrappedOverride={wrappedOverride}
      onWrappedChange={onWrappedChange}
    >
      {highlighterLanguageOf(language) === language ? (
        children
      ) : (
        <RenderErrorBoundary resetKeys={[code, language, state.diffThemeName]} fallback={children}>
          <Suspense fallback={children}>
            <SuspenseShikiCodeBlock
              className={`language-${language}`}
              code={code}
              themeName={state.diffThemeName}
              isStreaming={state.isStreaming}
            />
          </Suspense>
        </RenderErrorBoundary>
      )}
    </MarkdownCodeBlock>
  );
}
