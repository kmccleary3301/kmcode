import { assert, describe, it } from "@effect/vitest";

import { escapeNonAsciiJavaScript } from "./cli-ascii-output.ts";

describe("escapeNonAsciiJavaScript", () => {
  it("escapes non-ASCII strings, templates, regexes, identifiers, and comments", () => {
    const input = [
      "/* copyright © 2026 */",
      'const arrow = "Settings → Source Control";',
      "const tpl = `Hello ${name} — done…`;",
      "const query = tag`SELECT replace(x, '’', '') WHERE id = ${id} AND y = '‘'`;",
      "const units = { µs: 1, μs: 2 };",
      "const re = /^(?:🤖\\s*)?['’]/;",
      "const reU = /🤖/u;",
    ].join("\n");

    const output = escapeNonAsciiJavaScript(input);
    assert.isFalse(/[^\x00-\x7f]/.test(output), "expected pure ASCII output");
    assert.include(output, '"Settings \\u2192 Source Control"');
    assert.include(output, "`Hello ${name} \\u2014 done\\u2026`");
    assert.include(
      output,
      "tag`SELECT replace(x, '\\u2019', '') WHERE id = ${id} AND y = '\\u2018'`",
    );
    assert.include(output, "{ \\u00b5s: 1, \\u03bcs: 2 }");
    assert.include(output, "/^(?:\\ud83e\\udd16\\s*)?['\\u2019]/");
    assert.include(output, "/\\u{1f916}/u");

    // Verify runtime equivalence by evaluating the escaped code.
    const tag = (strings: TemplateStringsArray, ...values: ReadonlyArray<unknown>) =>
      strings.reduce(
        (acc, part, idx) => `${acc}${part}${idx < values.length ? String(values[idx]) : ""}`,
        "",
      );
    const evaluated = new Function(
      "name",
      "id",
      "tag",
      `${output}\nreturn { arrow, tpl, query, units, reMatch: re.test("🤖’"), reUMatch: reU.test("🤖") };`,
    )("Ada", 42, tag) as {
      arrow: string;
      tpl: string;
      query: string;
      units: Record<string, number>;
      reMatch: boolean;
      reUMatch: boolean;
    };
    assert.strictEqual(evaluated.arrow, "Settings → Source Control");
    assert.strictEqual(evaluated.tpl, "Hello Ada — done…");
    assert.strictEqual(evaluated.query, "SELECT replace(x, '’', '') WHERE id = 42 AND y = '‘'");
    assert.deepStrictEqual(evaluated.units, { µs: 1, μs: 2 });
    assert.isTrue(evaluated.reMatch);
    assert.isTrue(evaluated.reUMatch);
  });

  it("preserves escaped backslashes and leaves String.raw templates untouched", () => {
    const input = ['const escaped = "\\\\→";', "const raw = String.raw`keep → raw`;"].join("\n");

    const output = escapeNonAsciiJavaScript(input);
    assert.include(output, '"\\\\\\u2192"');
    assert.include(output, "String.raw`keep → raw`");
  });

  it("returns pure ASCII input unchanged", () => {
    const input = 'export const ok = "hello world";\n';
    assert.strictEqual(escapeNonAsciiJavaScript(input), input);
  });
});
