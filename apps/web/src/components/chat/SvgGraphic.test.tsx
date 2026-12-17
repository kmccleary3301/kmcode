import { describe, expect, it } from "vite-plus/test";

import { svgViewBoxSize } from "./SvgGraphic";

describe("expanded SVG sizing", () => {
  it("uses the intrinsic dimensions, not the origin, for a comma-separated viewBox", () => {
    expect(svgViewBoxSize("-4, 12, 100.5, 20")).toEqual({ width: 100.5, height: 20 });
  });

  it.each([null, "0 0 10", "0 0 NaN 20", "0 0 0 15", "0 0 10 -5"])(
    "keeps authored dimensions for an unusable viewBox: %s",
    (viewBox) => {
      expect(svgViewBoxSize(viewBox)).toBeNull();
    },
  );
});
