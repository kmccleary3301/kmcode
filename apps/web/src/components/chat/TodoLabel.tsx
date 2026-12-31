import { mayContainMath, parseMarkdownWithMath } from "@t3tools/shared/markdownMath";
import { memo, type ReactNode } from "react";
import { InlineLabelMath } from "../markdown/MarkdownMath";

// Agents also write q_phi without delimiters. Limit inference to standalone
// single-letter symbols with a named Greek subscript, never general snake_case.
const greekSubscript =
  /(?<![\p{L}\p{N}_.$/\\-])([a-z])_\\?(alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|varphi|chi|psi|omega)(?![\p{L}\p{N}_$/\\-]|\.[\p{L}\p{N}_])/giu;

export const TodoLabel = memo(function TodoLabel({ text }: { readonly text: string }) {
  if (!mayContainMath(text) && !/\b[a-z]_\\?[a-z]/i.test(text)) return text;

  // Only replace source ranges. Links, code, formatting and raw HTML stay inert.
  const tree = parseMarkdownWithMath(text);
  const offset = text.startsWith("\uFEFF") ? 1 : 0;
  const parts: ReactNode[] = [];
  let cursor = 0;
  function formula(start: number, end: number, tex: string) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<InlineLabelMath key={start} source={text.slice(start, end)} tex={tex} />);
    cursor = end;
  }
  function visit(node: (typeof tree)["children"][number]) {
    if (node.type === "link" || node.type === "linkReference") return;
    if ("children" in node) {
      node.children.forEach(visit);
      return;
    }
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined) return;
    const start = from + offset;
    const end = to + offset;
    if (node.type === "inlineMath" || node.type === "math") {
      formula(start, end, node.value);
    } else if (node.type === "text") {
      for (const match of text.slice(start, end).matchAll(greekSubscript)) {
        const index = start + match.index;
        formula(index, index + match[0].length, `${match[1]}_{\\${match[2]}}`);
      }
    }
  }
  tree.children.forEach(visit);
  if (cursor === 0) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
});
