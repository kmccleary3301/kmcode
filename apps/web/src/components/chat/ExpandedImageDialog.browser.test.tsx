import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ExpandedImageDialog } from "./ExpandedImageDialog";

const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

type MouseEventType = "mousePressed" | "mouseMoved" | "mouseReleased";

interface MouseEventParameters {
  type: MouseEventType;
  x: number;
  y: number;
  button: "left";
  buttons: number;
  clickCount: 1;
}

function dispatchMouseEvent(parameters: MouseEventParameters) {
  const session = cdp() as unknown as {
    send: (command: "Input.dispatchMouseEvent", params: MouseEventParameters) => Promise<void>;
  };
  return session.send("Input.dispatchMouseEvent", parameters);
}

describe("ExpandedImageDialog", () => {
  it("draws, erases and saves the draft image without closing its gallery", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 80;
    canvas.height = 64;
    const src = canvas.toDataURL("image/png");
    const file = new File([await (await fetch(src)).blob()], "shot.jpeg", { type: "image/png" });
    const save = vi.fn(async (edited: File) => ({ src, file: edited }));
    const onClose = vi.fn();
    await using screen = await render(
      <ExpandedImageDialog
        preview={{
          images: [
            {
              src,
              name: file.name,
              mimeType: file.type,
              edit: { file, name: file.name, mimeType: file.type, save },
            },
            { src: PIXEL, name: "other.png" },
          ],
          index: 0,
        }}
        onClose={onClose}
      />,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Draw on image" }));
    const overlay = screen.getByRole("img", { name: "Draw on shot.jpeg" });
    await expect.element(overlay).toBeVisible();
    const svg = overlay.element();
    if (!(svg instanceof SVGSVGElement)) throw new Error("Expected a drawing surface");
    const box = svg.getBoundingClientRect();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: MouseEventType, x: number, y: number) =>
      dispatchMouseEvent({
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const strokeCount = () => svg.querySelectorAll(":scope > path").length;
    const drawStroke = async (y: number) => {
      await mouse("mousePressed", box.left + 10, box.top + y);
      await mouse("mouseMoved", box.left + 40, box.top + y);
      await mouse("mouseReleased", box.left + 40, box.top + y);
      await vi.waitFor(() => expect(strokeCount()).toBeGreaterThan(0));
    };

    await drawStroke(12);
    await drawStroke(40);
    await vi.waitFor(() => expect(strokeCount()).toBe(2));
    const erase = screen.getByRole("button", { name: "Erase a stroke (E)" });
    await userEvent.click(erase);
    await mouse("mousePressed", box.left + 25, box.top + 40);
    await mouse("mouseReleased", box.left + 25, box.top + 40);
    await vi.waitFor(() => expect(strokeCount()).toBe(1));
    await expect.element(screen.getByRole("button", { name: "Done" })).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]?.[0].name).toBe("shot.png");
    await expect.element(screen.getByText("shot.png (1/2)")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Next media" })).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    { gesture: "backdrop to image", closes: false },
    { gesture: "image to backdrop", closes: false },
    { gesture: "backdrop to backdrop", closes: true },
  ])("only a click ending on the backdrop closes after $gesture", async ({ gesture, closes }) => {
    await page.viewport(1280, 800);
    const onClose = vi.fn();
    await using screen = await render(
      <ExpandedImageDialog
        preview={{ images: [{ src: PIXEL, name: "shot.png" }], index: 0 }}
        onClose={onClose}
      />,
      { router: false },
    );
    const image = screen.getByRole("img", { name: "shot.png", exact: true });
    await expect.element(image).toBeVisible();
    const popup = screen.getByRole("dialog").element();
    const popupBounds = popup.getBoundingClientRect();
    const imageBounds = image.element().getBoundingClientRect();
    const empty = { x: popupBounds.left + 8, y: popupBounds.top + popupBounds.height / 2 };
    const onImage = {
      x: imageBounds.left + imageBounds.width / 2,
      y: imageBounds.top + imageBounds.height / 2,
    };
    const from = gesture.startsWith("image") ? onImage : empty;
    const to = gesture.endsWith("image") ? onImage : empty;
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: MouseEventType, x: number, y: number) =>
      dispatchMouseEvent({
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });

    await mouse("mousePressed", from.x, from.y);
    await mouse("mouseMoved", to.x, to.y);
    await mouse("mouseReleased", to.x, to.y);

    if (closes) await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    else {
      await expect.element(image).toBeVisible();
      expect(onClose).not.toHaveBeenCalled();
    }
  });
});
