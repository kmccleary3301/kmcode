import { resolveHighlightLanguage } from "../lib/highlightLanguage";

// Fences enriched-markdown colours itself: cpp/highlight/CodeBlockLanguages.cpp entries with a default grammar.
const NATIVE_HIGHLIGHT_FENCES = new Set([
  "bash",
  "c",
  "css",
  "go",
  "golang",
  "html",
  "java",
  "javascript",
  "js",
  "json",
  "jsx",
  "markdown",
  "md",
  "py",
  "python",
  "rs",
  "rust",
  "sh",
  "shell",
  "ts",
  "tsx",
  "typescript",
  "yaml",
  "yml",
  "zsh",
]);

/** A fenced code block for `code`, with a backtick fence longer than any backtick run inside it. */
export function fencedCodeMarkdown(code: string, language: string): string {
  let longestRun = 0;
  for (const [run] of code.matchAll(/`+/g)) longestRun = Math.max(longestRun, run.length);
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}${language}\n${code}\n${fence}`;
}

const PREVIEW_SOURCE_LANGUAGES: Readonly<Record<string, string>> = {
  react: "tsx",
  mdx: "md",
  "stream-mdx": "md",
  d3: "js",
  three: "js",
};

/** The language a runnable fence is written in: `tsx-preview` holds TSX, `d3-preview` JavaScript. */
export function previewSourceLanguage(fence: string): string {
  if (!fence.endsWith("-preview")) return fence;
  const name = fence.slice(0, -"-preview".length);
  return PREVIEW_SOURCE_LANGUAGES[name] ?? name;
}

type CodeFenceRenderer =
  | { readonly kind: "mermaid" }
  | { readonly kind: "math" }
  | { readonly kind: "highlight"; readonly language: string }
  | { readonly kind: "native" };

/** Mermaid and math fences first: highlights knows `mermaid` too, and would claim it as code. */
export function codeFenceRenderer(fence: string, mathRenderingEnabled: boolean): CodeFenceRenderer {
  if (fence === "mermaid") return { kind: "mermaid" };
  if (fence === "math" && mathRenderingEnabled) return { kind: "math" };
  const name = fence.toLowerCase();
  if (NATIVE_HIGHLIGHT_FENCES.has(name)) return { kind: "native" };
  const language = resolveHighlightLanguage({ language: name });
  return language === "text" ? { kind: "native" } : { kind: "highlight", language };
}
