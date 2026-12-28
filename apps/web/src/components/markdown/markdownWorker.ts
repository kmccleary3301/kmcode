import { LANGUAGE_ALIASES } from "@stream-mdx/core";
import { serveMarkdownWorker } from "@stream-mdx/worker/engine";
import { createKmMarkdownExtensions, KM_MARKDOWN_EXTENSION_ID } from "./kmMarkdownExtensions";

// A fence the phone can run holds ordinary code, and is colored as such here.
Object.assign(LANGUAGE_ALIASES, {
  "tsx-preview": "tsx",
  "jsx-preview": "jsx",
  "react-preview": "tsx",
  "html-preview": "html",
  "js-preview": "javascript",
  "d3-preview": "javascript",
  "three-preview": "javascript",
  "mdx-preview": "markdown",
  "stream-mdx-preview": "markdown",
});

serveMarkdownWorker({
  extensions: createKmMarkdownExtensions(),
  extensionId: KM_MARKDOWN_EXTENSION_ID,
});
