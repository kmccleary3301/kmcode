import { describe, expect, it } from "vite-plus/test";
import { inspectFenceSource } from "./MarkdownCode";

describe("inspectFenceSource container indentation stripping", () => {
  it("strips ordered-list container spaces when sourceRange starts at the opening fence", () => {
    const full = [
      "1. **macOS TCC toggle:** run:",
      "   ```bash",
      "   node scripts/cua-os-smoke.mjs --live-app Calculator",
      "     --extra-flag",
      "   ```",
    ].join("\n");
    const fenceFrom = full.indexOf("```bash");
    const lineStart = full.lastIndexOf("\n", fenceFrom - 1) + 1;
    const prefix = full.slice(lineStart, fenceFrom);
    const parsed = inspectFenceSource(full.slice(fenceFrom), prefix);

    expect(parsed).toEqual({
      info: "bash",
      isClosed: true,
      isFenced: true,
      body: "node scripts/cua-os-smoke.mjs --live-app Calculator\n  --extra-flag\n",
    });
  });

  it("strips tab-indented nested fences and preserves extra indentation", () => {
    const full = ["1. Item", "\t```sh", "\techo one", "\t  echo two", "\t```"].join("\n");
    const fenceFrom = full.indexOf("```sh");
    const lineStart = full.lastIndexOf("\n", fenceFrom - 1) + 1;
    const parsed = inspectFenceSource(full.slice(fenceFrom), full.slice(lineStart, fenceFrom));

    expect(parsed.body).toBe("echo one\n  echo two\n");
    expect(parsed.isClosed).toBe(true);
    expect(parsed.isFenced).toBe(true);
  });

  it("strips same-line list marker indentation and blockquote prefixes", () => {
    const listFull = ["- ```bash", "  echo hi", "  ```"].join("\n");
    const listFrom = listFull.indexOf("```bash");
    expect(inspectFenceSource(listFull.slice(listFrom), listFull.slice(0, listFrom)).body).toBe(
      "echo hi\n",
    );

    const quoteFull = ["> 1. Item", ">    ```bash", ">    echo quoted", ">    ```"].join("\n");
    const quoteFrom = quoteFull.indexOf("```bash");
    const quoteLineStart = quoteFull.lastIndexOf("\n", quoteFrom - 1) + 1;
    expect(
      inspectFenceSource(quoteFull.slice(quoteFrom), quoteFull.slice(quoteLineStart, quoteFrom))
        .body,
    ).toBe("echo quoted\n");
  });

  it("preserves top-level code indentation and blank lines untouched", () => {
    const topLevel = ["```ts", "  const x = 1;", "", "    const y = 2;", "```"].join("\n");
    expect(inspectFenceSource(topLevel)).toEqual({
      info: "ts",
      isClosed: true,
      isFenced: true,
      body: "  const x = 1;\n\n    const y = 2;\n",
    });
  });

  it("strips container indentation even while streaming an unclosed fence", () => {
    const streaming = ["1. Run:", "   ```bash", "   echo streaming"].join("\n");
    const fenceFrom = streaming.indexOf("```bash");
    const lineStart = streaming.lastIndexOf("\n", fenceFrom - 1) + 1;
    const parsed = inspectFenceSource(
      streaming.slice(fenceFrom),
      streaming.slice(lineStart, fenceFrom),
    );

    expect(parsed).toEqual({
      info: "bash",
      isClosed: false,
      isFenced: true,
      body: "echo streaming",
    });
  });

  it("marks bare backtick and tilde fences without a language as fenced and strips enclosures", () => {
    const bareBackticks = ["```", "gcloud auth login --no-launch-browser", "```"].join("\n");
    expect(inspectFenceSource(bareBackticks)).toEqual({
      info: "",
      isClosed: true,
      isFenced: true,
      body: "gcloud auth login --no-launch-browser\n",
    });

    const bareTildes = ["~~~", "echo tilde", "~~~"].join("\n");
    expect(inspectFenceSource(bareTildes)).toEqual({
      info: "",
      isClosed: true,
      isFenced: true,
      body: "echo tilde\n",
    });

    const nestedBare = [
      "2. Sign in to Google again. Run this:",
      "",
      "   ```",
      "   gcloud auth login --no-launch-browser",
      "   ```",
    ].join("\n");
    const fenceFrom = nestedBare.indexOf("```");
    const lineStart = nestedBare.lastIndexOf("\n", fenceFrom - 1) + 1;
    expect(
      inspectFenceSource(nestedBare.slice(fenceFrom), nestedBare.slice(lineStart, fenceFrom)),
    ).toEqual({
      info: "",
      isClosed: true,
      isFenced: true,
      body: "gcloud auth login --no-launch-browser\n",
    });

    expect(inspectFenceSource("    const indented = 1;")).toEqual({
      info: "",
      isClosed: false,
      isFenced: false,
      body: "    const indented = 1;",
    });
  });
});
