import "~/index.css";
import { EnvironmentId, ThreadId, type DesktopCuaLivePreviewEvent } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { ChatCanvasContext } from "../chat/ChatCanvasContext";
import { resolveChatCanvasLayout } from "../chat/chatCanvasLayout";
import { ToolActivityIconView } from "../chat/TimelineToolActivityIcon";
import { ComputerPreviewStack, ComputerUsePreview } from "./ComputerUsePreview";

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
const home = { x: 0, y: 0, ...container };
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
    <ComputerPreviewStack {...{ images, container, home, open, close }} obstacle={null} />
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
      home={{ ...home, width }}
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
      home={home}
      open={vi.fn()}
      close={vi.fn()}
      obstacle={null}
    />,
  );
  const badge = screen.container.querySelector("[data-computer-live-badge]");
  expect(badge?.textContent).toContain("LIVE · Calculator");
});

it("drags past the chat column to the edges of the pane and stays there for the next turn", async () => {
  const pane = { width: 1000, height: 700 };
  const stack = (
    <ComputerPreviewStack
      images={[a]}
      container={pane}
      home={{ x: 0, y: 52, width: 560, height: 400 }}
      open={vi.fn()}
      close={vi.fn()}
      obstacle={null}
    />
  );
  const bounds = (screen: Awaited<ReturnType<typeof render>>) =>
    screen.getByRole("group").element().getBoundingClientRect();
  {
    await using screen = await render(stack);
    const origin = screen.container.getBoundingClientRect();
    const front = screen.container.querySelector('button[data-front="true"]')!;
    await drag(front, 5000, 5000);
    expect(bounds(screen).right - origin.left).toBeCloseTo(pane.width - 12);
    expect(bounds(screen).bottom - origin.top).toBeCloseTo(pane.height - 12);
    await drag(front, -5000, -5000);
    expect(bounds(screen).top - origin.top).toBeCloseTo(12);
  }
  await using next = await render(stack);
  const origin = next.container.getBoundingClientRect();
  expect(bounds(next).left - origin.left).toBeCloseTo(12);
  expect(bounds(next).top - origin.top).toBeCloseTo(12);
});

it("shows a live window only in the thread using it, clipped to the window's own corners", async () => {
  let emit: (event: DesktopCuaLivePreviewEvent) => void = () => {};
  const closeStream = vi.fn(async () => {});
  using _bridge = stubGlobal("desktopBridge", {
    cuaLivePreview: {
      onEvent: (listener: typeof emit) => {
        emit = listener;
        return () => {};
      },
      close: closeStream,
    },
  });
  const layer = document.body.appendChild(document.createElement("div"));
  using _layer = { [Symbol.dispose]: () => layer.remove() };
  layer.style.cssText = "position:absolute;inset:0";
  const chat = (threadId: string) => (
    <AppAtomRegistryProvider>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: () => {},
          detailsCardTopInset: 0,
          preferredDetailsCard: null,
          detailsCardPlacement: null,
        }}
      >
        <ComputerUsePreview
          key={threadId}
          thread={{
            environmentId: EnvironmentId.make("environment-local"),
            threadId: ThreadId.make(threadId),
          }}
          frames={[]}
          composerHeight={0}
          detailsOpen={false}
          layer={layer}
          open={vi.fn()}
        />
      </ChatCanvasContext>
    </AppAtomRegistryProvider>
  );
  await using screen = await render(chat("other"));
  const frame = {
    type: "frame",
    leaseId: "desktop:42:9001",
    threadId: "working",
    pid: 42,
    windowId: "9001",
    appName: "Calculator",
    mimeType: "image/png",
    dataBase64:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    width: 230,
    height: 408,
    cornerRadius: 26,
    timestampMs: 1,
    sequence: 1,
  } satisfies DesktopCuaLivePreviewEvent;
  await act(() => emit(frame));
  expect(layer.querySelector("img")).toBeNull();
  expect(closeStream).not.toHaveBeenCalled();

  await screen.rerender(chat("working"));
  await act(() => emit({ ...frame, sequence: 2 }));
  const image = layer.querySelector("img")!;
  expect(layer.textContent).toContain("Calculator");
  const scale = image.getBoundingClientRect().width / frame.width;
  expect(Number.parseFloat(getComputedStyle(image).borderTopLeftRadius)).toBeGreaterThanOrEqual(
    frame.cornerRadius * scale,
  );
});
