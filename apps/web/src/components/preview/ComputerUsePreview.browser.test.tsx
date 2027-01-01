import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { ToolActivityIconView } from "../chat/TimelineToolActivityIcon";
import { ComputerPreviewStack } from "./ComputerUsePreview";

it("shows the moving pointer over the app identity only while operating the computer", async () => {
  const icon = (running: boolean) => (
    <ToolActivityIconView
      fallbackName={running ? "computer-running" : "computer"}
      icon={running ? { _tag: "website", pageUrl: "https://example.com" } : undefined}
      className="size-4"
      muted={false}
    />
  );
  await using screen = await render(icon(true));
  const pointer = screen.container.querySelector("[data-computer-pointer]")!;
  expect(pointer).not.toBeNull();
  const motion = pointer.getAnimations({ subtree: true });
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    expect(motion).toHaveLength(0);
  } else {
    await Promise.all(motion.map((animation) => animation.ready));
    expect(motion.every((animation) => animation.playState === "running")).toBe(true);
    for (const animation of motion) animation.pause();
    const at = (ms: number) => {
      for (const animation of motion) animation.currentTime = ms;
      return pointer.getBoundingClientRect().x;
    };
    expect(at(720)).toBeLessThan(at(0));
    expect(at(1470)).toBeGreaterThan(at(720));
    at(1740);
    expect(
      Number(getComputedStyle(pointer.querySelector("[data-computer-click]")!).opacity),
    ).toBeGreaterThan(0);
  }
  await screen.rerender(icon(false));
  expect(screen.container.querySelector("[data-computer-pointer]")).toBeNull();
  expect(screen.container.getAnimations({ subtree: true })).toHaveLength(0);
});
const container = { width: 760, height: 460 };
const image = (color: string) => ({
  targetKey: color,
  dimensions: { width: 1600, height: 1000 },
  src: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="${color}"/></svg>`)}`,
});
const a = image("teal");
const b = image("indigo");

it("brings a second window forward, shuffles without remounting, opens the chosen snapshot and closes", async () => {
  const open = vi.fn();
  const close = vi.fn();
  const stack = (images: (typeof a)[]) => (
    <ComputerPreviewStack {...{ images, container, open, close }} obstacle={null} />
  );
  await using screen = await render(stack([a]));
  const front = () =>
    screen.container.querySelector<HTMLButtonElement>('button[data-front="true"]')!;
  const first = front();
  expect(first.querySelector("img")?.src).toBe(a.src);
  await screen.rerender(stack([b, a]));
  expect(front().querySelector("img")?.src).toBe(b.src);
  await act(() => first.click());
  expect(front()).toBe(first);
  await act(() => first.click());
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ index: 1 }));
  await screen.getByRole("button", { name: "Open preview" }).first().hover();
  await screen.getByRole("button", { name: "Close floating preview" }).click();
  expect(close).toHaveBeenCalledOnce();
});

async function drag(handle: Element, dx: number, dy: number) {
  // Synthetic pointer events have no native pointer to capture.
  using _capture = vi.spyOn(handle, "setPointerCapture").mockImplementation(() => {});
  const pointer = { bubbles: true, pointerId: 1, button: 0, isPrimary: true, buttons: 1 };
  await act(() => {
    handle.dispatchEvent(new PointerEvent("pointerdown", pointer));
    handle.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: dx, clientY: dy }));
    handle.dispatchEvent(new PointerEvent("pointerup", { ...pointer, buttons: 0 }));
  });
}

it("drags without opening, resizes from the opposite corner, and fits a narrowed chat", async () => {
  const open = vi.fn();
  const stack = (width: number) => (
    <ComputerPreviewStack
      images={[a]}
      container={{ ...container, width }}
      open={open}
      close={vi.fn()}
      obstacle={null}
    />
  );
  await using screen = await render(stack(container.width));
  const button = screen.container.querySelector<HTMLButtonElement>('button[data-front="true"]')!;
  const bounds = () => screen.getByRole("group").element().getBoundingClientRect();
  const start = bounds();
  await drag(button, -124, 60);
  button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(open).not.toHaveBeenCalled();
  const moved = bounds();
  expect(moved.x).toBeCloseTo(start.x - 124);
  expect(moved.y).toBeCloseTo(start.y + 60);
  await drag(screen.container.querySelector('[data-computer-resize="southwest"]')!, -80, 50);
  const resized = bounds();
  expect(resized.width).toBeCloseTo(moved.width + 80);
  expect(resized.height).toBeCloseTo(moved.height + 50);
  expect(resized.right).toBeCloseTo(moved.right);
  await screen.rerender(stack(280));
  expect(bounds().right).toBeLessThanOrEqual(280);
});

it("displays the live badge for streaming desktop frames", async () => {
  await using screen = await render(
    <ComputerPreviewStack
      images={[{ ...a, targetKey: "live:desktop:42:9001", liveLabel: "LIVE · Calculator" }]}
      container={container}
      open={vi.fn()}
      close={vi.fn()}
      obstacle={null}
    />,
  );
  const badge = screen.container.querySelector("[data-computer-live-badge]");
  expect(badge?.textContent).toContain("LIVE · Calculator");
});
