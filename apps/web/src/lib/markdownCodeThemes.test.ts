import { getResolvedOrResolveTheme, type DiffsTheme } from "@pierre/diffs";
import { STREAM_MDX_SCHEMA_VERSION, type WorkerOut } from "@stream-mdx/core";
import { MarkdownEngine } from "@stream-mdx/worker/engine";
import type { ThemeSyntax } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import { convertMarkdownCodeTheme } from "./markdownCodeThemes";
import { readableOnLightCode } from "./readableSyntaxTheme";

type TextmateTheme = NonNullable<DiffsTheme["textmate"]>;

async function resolvedTextmate(name: "pierre-light" | "pierre-dark"): Promise<TextmateTheme> {
  const theme = await getResolvedOrResolveTheme(name, "shiki-js");
  if (!theme.textmate) throw new Error(`${name} has no TextMate registration`);
  return theme.textmate;
}

async function expectEngineAccepts(
  themes: Readonly<{ light: TextmateTheme; dark: TextmateTheme }>,
): Promise<void> {
  const messages: WorkerOut[] = [];
  const engine = new MarkdownEngine({ post: (message) => messages.push(message) });
  try {
    await engine.handle({
      type: "INIT",
      schemaVersion: STREAM_MDX_SCHEMA_VERSION,
      themes,
      highlightEngine: "oniguruma",
      docPlugins: {
        codeHighlighting: "final",
        outputMode: "tokens",
        emitHighlightTokens: true,
      },
    });
    await engine.handle({ type: "APPEND", text: "```ts\nconst answer = 42;\n```" });
    await engine.handle({ type: "FINALIZE" });
    await engine.handle({ type: "DUMP_BLOCKS" });

    expect(
      messages.filter((message) => message.type === "ERROR" && message.phase === "INIT"),
    ).toEqual([]);
    const dump = messages.find((message) => message.type === "DUMP_BLOCKS");
    if (dump?.type !== "DUMP_BLOCKS") throw new Error("Markdown engine did not dump blocks");
    expect(JSON.stringify(dump.blocks)).toMatch(/"fg":"#[0-9a-f]{6}/i);
  } finally {
    engine.dispose();
  }
}

const syntax: ThemeSyntax = {
  foreground: { color: "#202020" },
  comment: { color: "#123456", font_style: "italic" },
  keyword: { color: "#abcdef", font_weight: 700 },
  function: { color: "#876543" },
};

describe("markdown code themes", () => {
  it("keeps the name of a bundled Pierre theme", async () => {
    const pierreDark = await resolvedTextmate("pierre-dark");
    const converted = convertMarkdownCodeTheme("pierre-dark", "dark", pierreDark);

    expect(converted.name).toBe("pierre-dark");
    expect(converted).toEqual(pierreDark);
  });

  it("applies the readable-light transform to every syntax foreground", async () => {
    const pierreLight = await resolvedTextmate("pierre-light");
    const converted = convertMarkdownCodeTheme("t3-light", "light", pierreLight);

    expect(converted.name).toBe("t3-light");
    expect(
      converted.settings.map((rule) =>
        typeof rule.settings.foreground === "string"
          ? readableOnLightCode(rule.settings.foreground)
          : undefined,
      ),
    ).toEqual(
      pierreLight.settings.map((rule) =>
        typeof rule.settings.foreground === "string"
          ? readableOnLightCode(rule.settings.foreground)
          : undefined,
      ),
    );
    expect(
      converted.settings.find(
        (rule) =>
          rule.scope === "comment" || (Array.isArray(rule.scope) && rule.scope.includes("comment")),
      )?.settings.foreground,
    ).toBe(readableOnLightCode("#737373"));
  });

  it("overrides TextMate scopes from imported syntax with a content-hashed name", async () => {
    const pierreLight = await resolvedTextmate("pierre-light");
    const converted = convertMarkdownCodeTheme(
      "t3-syntax-light-stale",
      "light",
      pierreLight,
      syntax,
    );
    const overrides = converted.settings.slice(pierreLight.settings.length);

    expect(converted.name).toMatch(/^t3-syntax-light-/);
    expect(converted.colors?.foreground).toBe("#202020");
    expect(
      overrides.some(
        (rule) =>
          Array.isArray(rule.scope) &&
          rule.scope.includes("comment") &&
          rule.settings.foreground === "#123456" &&
          rule.settings.fontStyle === "italic",
      ),
    ).toBe(true);
    expect(
      overrides.some(
        (rule) =>
          Array.isArray(rule.scope) &&
          rule.scope.includes("keyword.control") &&
          rule.settings.foreground === "#abcdef" &&
          rule.settings.fontStyle === "bold",
      ),
    ).toBe(true);
  });

  it("accepts every converted theme in the real Markdown engine", async () => {
    const pierreLight = await resolvedTextmate("pierre-light");
    const pierreDark = await resolvedTextmate("pierre-dark");
    const bundled = { light: pierreLight, dark: pierreDark };
    const readable = {
      light: convertMarkdownCodeTheme("t3-light", "light", pierreLight),
      dark: pierreDark,
    };
    const imported = {
      light: convertMarkdownCodeTheme("t3-syntax-light-source", "light", pierreLight, syntax),
      dark: convertMarkdownCodeTheme("t3-syntax-dark-source", "dark", pierreDark, syntax),
    };

    await expectEngineAccepts(bundled);
    await expectEngineAccepts(readable);
    await expectEngineAccepts(imported);
  });
});
