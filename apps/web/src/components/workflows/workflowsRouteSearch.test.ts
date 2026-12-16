import { describe, expect, it } from "vite-plus/test";

import { validateWorkflowsSearch } from "../../routes/_chat.workflows";

describe("workflows route search", () => {
  it("cuts long env and run parameters at grapheme boundaries and keeps file paths whole", () => {
    const env = "a".repeat(199);
    const run = "b".repeat(199);
    const file = `${"c".repeat(199)}🚀`;
    const search = validateWorkflowsSearch({ env: `${env}😀`, run: `${run}🐛`, file });

    expect(search).toMatchObject({ env, run, file });
  });

  it("drops blank and non-string env, run, and file parameters", () => {
    const nonStrings = validateWorkflowsSearch({ env: 123, run: 456, file: 789 });
    expect(nonStrings.env).toBeUndefined();
    expect(nonStrings.run).toBeUndefined();
    expect(nonStrings.file).toBeUndefined();

    const blank = validateWorkflowsSearch({ env: " ", run: " ", file: " " });
    expect(blank.env).toBeUndefined();
    expect(blank.run).toBeUndefined();
    expect(blank.file).toBeUndefined();

    const blankUntilTheLimit = " ".repeat(200) + "x";
    const search = validateWorkflowsSearch({ env: blankUntilTheLimit, run: blankUntilTheLimit });
    expect(search.env).toBeUndefined();
    expect(search.run).toBeUndefined();
  });
});
