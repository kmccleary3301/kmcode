import { expect, it } from "vite-plus/test";

import { resolveDiffThemeName } from "./diffRendering";
import { codeThemeOverride, getSyntaxHighlighterPromise } from "./syntaxHighlighting";

it("highlights TypeScript with VS Code's high-contrast palette without replacing the app theme", async () => {
  const appTheme = resolveDiffThemeName("light");
  const override = codeThemeOverride("vscode-default-high-contrast");
  if (override === undefined) throw new Error("Expected high-contrast code theme");
  const highlighter = await getSyntaxHighlighterPromise("typescript");
  const { bg, fg, tokens } = highlighter.codeToTokens(
    'const arg = "text";\nif (arg) run(arg); // comment',
    { lang: "typescript", theme: override.theme },
  );
  expect(bg?.toLowerCase()).toBe("#000000");
  expect(fg?.toLowerCase()).toBe("#ffffff");
  const expected: ReadonlyArray<Readonly<{ source: string; color: string }>> = [
    { source: "const", color: "#569cd6" },
    { source: "arg", color: "#9cdcfe" },
    { source: "text", color: "#ce9178" },
    { source: "if", color: "#c586c0" },
    { source: "run", color: "#dcdcaa" },
    { source: "comment", color: "#7ca668" },
  ];
  const allTokens = tokens.flat();
  for (const { source, color } of expected) {
    const token = allTokens.find((part) => part.content.includes(source));
    expect(token?.color?.toLowerCase(), source).toBe(color);
  }
  expect(override.themeType).toBe("dark");
  expect(codeThemeOverride("dark")).toEqual({
    theme: resolveDiffThemeName("dark"),
    themeType: "dark",
  });
  expect(codeThemeOverride("app")).toBeUndefined();
  expect(resolveDiffThemeName("light")).toBe(appTheme);
});
