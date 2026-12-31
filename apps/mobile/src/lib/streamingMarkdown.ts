import {
  createBoundedTailProjector,
  type BoundedTailProjector,
} from "@stream-mdx/react-native/engine";
import { markdownWithInlineHtmlFormatting } from "./markdownDocument";

export type StreamingMarkdownProjector = BoundedTailProjector;

/**
 * Keeps fence/disclosure state incrementally and asks `@stream-mdx/react-native`
 * (backed by `@stream-mdx/core`) to repair only a bounded live tail.
 */
export function createStreamingMarkdownProjector(): StreamingMarkdownProjector {
  return createBoundedTailProjector({
    maxTailChars: 512,
    preprocessCandidate: markdownWithInlineHtmlFormatting,
  });
}
