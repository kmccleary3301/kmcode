import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ShimmerLayers } from "./shimmer";

describe("ShimmerLayers", () => {
  it("keeps the label's own nodes mounted as the sweep starts and stops", async () => {
    await using screen = await render(
      <ShimmerLayers active={false} underlay>
        <span data-testid="label">Reading</span>
      </ShimmerLayers>,
      { router: false, locale: false },
    );
    const label = screen.container.querySelector('[data-testid="label"]');

    await screen.rerender(
      <ShimmerLayers active underlay>
        <span data-testid="label">Reading</span>
      </ShimmerLayers>,
    );
    expect(screen.container.querySelector('.shimmer-base > [data-testid="label"]')).toBe(label);

    await screen.rerender(
      <ShimmerLayers active={false} underlay>
        <span data-testid="label">Reading</span>
      </ShimmerLayers>,
    );
    expect(screen.container.querySelector('.shimmer-base > [data-testid="label"]')).toBe(label);
    expect(screen.container.querySelector(".shimmer-clip")).toBeNull();
  });

  it("hides the sweep copies from assistive tech and interaction", async () => {
    await using screen = await render(
      <ShimmerLayers active underlay>
        <span data-testid="label">Reading</span>
      </ShimmerLayers>,
      { router: false, locale: false },
    );
    const clip = screen.container.querySelector(".shimmer-clip");

    expect(clip?.getAttribute("aria-hidden")).toBe("true");
    expect(clip?.hasAttribute("inert")).toBe(true);
  });
});
