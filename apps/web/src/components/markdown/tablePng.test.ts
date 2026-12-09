import { describe, expect, it } from "vite-plus/test";

import { resolveCellTextAlignment, wrapTableCellLines } from "./tablePng";

const measure = (text: string) => text.replace(/\u200D/g, "").length * 10;

describe("tablePng RTL and mixed-direction layout", () => {
  it("resolves logical start/end alignment according to text direction", () => {
    expect(resolveCellTextAlignment("start", "rtl")).toBe("right");
    expect(resolveCellTextAlignment("end", "rtl")).toBe("left");
    expect(resolveCellTextAlignment("start", "ltr")).toBe("left");
    expect(resolveCellTextAlignment("end", "ltr")).toBe("right");
    expect(resolveCellTextAlignment("center", "rtl")).toBe("center");
  });

  it("inserts ZWJ across soft line breaks between joining Arabic letters", () => {
    const lines = wrapTableCellLines(measure, "مستقبلمتصل", 40);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]!.endsWith("\u200D")).toBe(true);
    expect(lines[1]!.startsWith("\u200D")).toBe(true);
    expect(lines.map((line) => line.replace(/\u200D/g, "")).join("")).toBe("مستقبلمتصل");
  });

  it("does not add ZWJ after right-joining-only Arabic letters", () => {
    // 'ر' (U+0631) does not join to the following letter on the left.
    const lines = wrapTableCellLines(measure, "ابجرست", 40);
    expect(lines).toEqual(["ابجر", "ست"]);
  });

  it("wraps mixed LTR digits and Arabic text within maxWidth", () => {
    const lines = wrapTableCellLines(measure, "12345مستقبلمتصل", 70);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(measure(line)).toBeLessThanOrEqual(70);
    }
    expect(lines.map((line) => line.replace(/\u200D/g, "")).join("")).toBe("12345مستقبلمتصل");
  });
});
