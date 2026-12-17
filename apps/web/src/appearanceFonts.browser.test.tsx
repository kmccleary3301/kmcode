import "./index.css";
import { expect, it } from "vite-plus/test";
import { render } from "../test/render";

it("uses the platform interface font and loads bundled Inter independently for a surface", async () => {
  await using screen = await render(
    <div data-t3-app="">
      <span>Interface</span>
      <span data-t3-part="composer">Composer</span>
    </div>,
  );
  const ui = screen.getByText("Interface").element();
  const composer = screen.getByText("Composer").element();
  screen.container.style.setProperty("--font-composer", "Inter");
  screen.container.style.setProperty("--font-weight-composer", "620");
  screen.container.style.setProperty("--font-size-composer", "19px");
  const faces = await document.fonts.load('620 19px "Inter"');
  expect(faces.some((face) => face.status === "loaded")).toBe(true);
  // macOS Chromium reports BlinkMacSystemFont as "system-ui" in computed styles.
  expect(getComputedStyle(ui).fontFamily).toMatch(
    /^-apple-system, (BlinkMacSystemFont|"system-ui"), "Segoe UI"/,
  );
  expect(getComputedStyle(composer).fontFamily).toBe("Inter");
  expect(getComputedStyle(composer).fontWeight).toBe("620");
  expect(getComputedStyle(composer).fontSize).toBe("19px");
});
