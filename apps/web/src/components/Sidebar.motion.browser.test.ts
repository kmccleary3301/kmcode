import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { createSidebarListMotion } from "./Sidebar.motion";

describe("sidebar list motion", () => {
  it("cuts the whole reorder when a row would cross the viewport edge or nine rows move", async () => {
    await using screen = await render(null);
    const viewport = document.createElement("div");
    viewport.dataset.slot = "scroll-area-viewport";
    viewport.style.cssText = "height: 180px; overflow: auto; overflow-anchor: none";
    const list = document.createElement("ul");
    list.style.cssText = "position: relative; margin: 0";
    for (let i = 0; i < 9; i++) {
      const row = document.createElement("li");
      row.style.height = "20px";
      list.append(row);
    }
    viewport.append(list);
    screen.container.append(viewport);
    const motion = createSidebarListMotion(list);
    motion.update(false);
    const moveToFront = (index: number) => {
      list.prepend(list.children[index]!);
      motion.update(true);
      return list.getAnimations({ subtree: true }).length;
    };
    expect(moveToFront(7)).toBe(8);
    expect(moveToFront(8)).toBe(0);
    viewport.style.height = "40px";
    expect(moveToFront(2)).toBe(0);
    motion.dispose();
  });

  it("carries the row that passes the others over them, until it lands", async () => {
    await using screen = await render(null);
    const list = document.createElement("ul");
    list.style.cssText = "position: relative; margin: 0";
    for (let i = 0; i < 4; i++) {
      const row = document.createElement("li");
      row.style.height = "20px";
      list.append(row);
    }
    screen.container.append(list);
    const motion = createSidebarListMotion(list);
    motion.update(false);
    const pinned = list.children[3]!;
    list.prepend(pinned);
    motion.update(true);
    expect([...list.querySelectorAll("[data-sidebar-carried]")]).toEqual([pinned]);
    for (const animation of list.getAnimations({ subtree: true })) animation.finish();
    await vi.waitFor(() => expect(list.querySelector("[data-sidebar-carried]")).toBeNull());
    motion.dispose();
  });

  // regression: #52953 a short list absorbed the release padding and kept it, lifting the shelves
  it("drops release padding a short list's free space absorbs", async () => {
    await using screen = await render(null);
    const viewport = document.createElement("div");
    viewport.dataset.slot = "scroll-area-viewport";
    viewport.style.cssText = "display: flex; flex-direction: column; height: 300px; overflow: auto";
    const list = document.createElement("ul");
    list.style.cssText = "position: relative; flex: 1; margin: 0";
    for (let index = 0; index < 3; index++) {
      const row = document.createElement("li");
      row.style.height = "40px";
      list.append(row);
    }
    const dragSpacer = document.createElement("li");
    dragSpacer.style.cssText = "position: absolute; inset-inline: 0; bottom: -120px; height: 1px";
    list.append(dragSpacer);
    viewport.append(list);
    screen.container.append(viewport);
    const motion = createSidebarListMotion(list);
    motion.update(false);

    viewport.scrollTop = 100;
    motion.release(0);
    dragSpacer.remove();
    motion.update(false);

    expect(list.style.paddingBottom).toBe("");
    expect(viewport.scrollTop).toBe(0);
    motion.dispose();
  });
});
