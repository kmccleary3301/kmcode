import { Children, isValidElement, type ReactNode } from "react";
import type { InlineNodeViewProps, MathEngine } from "@stream-mdx/react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { useChatMarkdownRendererState } from "./markdownContext";

const KATEX_ERROR_CLASS = /class\s*=\s*["'][^"']*\bkatex-error\b/iu;
const CONTROL_SEQUENCE_PATTERN = /\\(?:[A-Za-z]+|[^A-Za-z\s])/gu;
const KATEX_MAX_EXPAND = 200;

function renderKatexOutput(
  tex: string,
  displayMode: boolean,
  macros?: Readonly<Record<string, string>>,
): ReactNode {
  try {
    const html = katex.renderToString(tex, {
      displayMode,
      trust: false,
      strict: "error",
      throwOnError: false,
      maxExpand: KATEX_MAX_EXPAND,
      ...(macros !== undefined ? { macros: { ...macros } } : {}),
    });
    return (
      <span
        className="chat-markdown-katex-output"
        data-km-katex-error={KATEX_ERROR_CLASS.test(html) ? "true" : undefined}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX output is trusted
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch {
    return (
      <span className="katex-error" data-km-katex-error="true">
        {tex}
      </span>
    );
  }
}

function texReferencesAnyMacro(tex: string, macros: Readonly<Record<string, string>>): boolean {
  CONTROL_SEQUENCE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CONTROL_SEQUENCE_PATTERN.exec(tex)) !== null) {
    if (Object.hasOwn(macros, match[0])) {
      return true;
    }
  }
  return false;
}

/** KM's KaTeX settings, shared by the native math engine and its presentation wrapper. */
export const chatMarkdownMathEngine: MathEngine = Object.freeze({
  id: "km-katex-v1",
  render(tex: string, { displayMode }: { readonly displayMode: boolean }) {
    return renderKatexOutput(tex, displayMode);
  },
});

type MathOutputProps = {
  readonly className?: unknown;
  readonly children?: ReactNode;
  readonly dangerouslySetInnerHTML?: { readonly __html?: unknown };
  readonly "data-km-katex-error"?: unknown;
};

function containsKatexError(node: ReactNode): boolean {
  return Children.toArray(node).some((child) => {
    if (!isValidElement<MathOutputProps>(child)) return false;
    const className = typeof child.props.className === "string" ? child.props.className : "";
    const html = child.props.dangerouslySetInnerHTML?.__html;
    return (
      child.props["data-km-katex-error"] === true ||
      child.props["data-km-katex-error"] === "true" ||
      className.split(/\s+/u).includes("katex-error") ||
      (typeof html === "string" && KATEX_ERROR_CLASS.test(html)) ||
      containsKatexError(child.props.children)
    );
  });
}

/** Compact labels stay inline, including display-delimited math. */
export function InlineLabelMath({
  tex,
  source,
}: {
  readonly tex: string;
  readonly source: string;
}) {
  const output = renderKatexOutput(tex, false);
  if (containsKatexError(output)) return source;
  return (
    <span className="inline-label-math" data-markdown-math="inline" data-markdown-copy={source}>
      {output}
    </span>
  );
}

export function MarkdownMathPresentation({ node, children }: InlineNodeViewProps) {
  const markdownState = useChatMarkdownRendererState();
  if (node.kind !== "math-inline" && node.kind !== "math-display") return children ?? null;

  const display = node.kind === "math-display";
  const copySource = display ? `\\[\n${node.tex}\n\\]\n\n` : `\\(${node.tex}\\)`;
  const Wrapper = display ? "div" : "span";
  const mathMacros = markdownState?.mathMacros;
  const shouldRerenderWithMacros =
    mathMacros !== undefined &&
    Object.keys(mathMacros).length > 0 &&
    (containsKatexError(children) || texReferencesAnyMacro(node.tex, mathMacros));
  const rendered = shouldRerenderWithMacros
    ? renderKatexOutput(node.tex, display, mathMacros)
    : children;

  if (containsKatexError(rendered)) {
    return (
      <Wrapper
        className={
          display ? "katex-display chat-markdown-math-source" : "chat-markdown-math-source"
        }
        data-markdown-math={display ? "display" : "inline"}
        data-markdown-copy={copySource}
      >
        {display ? `\\[\n${node.tex}\n\\]` : `\\(${node.tex}\\)`}
      </Wrapper>
    );
  }

  return (
    <Wrapper
      className={display ? "chat-markdown-math-display" : undefined}
      data-markdown-math={display ? "display" : "inline"}
      data-markdown-copy={copySource}
    >
      {rendered}
    </Wrapper>
  );
}
