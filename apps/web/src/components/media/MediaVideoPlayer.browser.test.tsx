import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { MediaVideoPlayer } from "./MediaVideoPlayer";
import "../../index.css";

describe("MediaVideoPlayer", () => {
  it("downloads only after Play, keeps the active signed URL, and cancels on close", async () => {
    const poster = document.createElement("canvas").toDataURL("image/jpeg");
    const originalFetch = window.fetch;
    using _preview = vi
      .spyOn(window, "fetch")
      .mockImplementation((input, init) =>
        String(input).includes("/api/media-preview/signed/pending-video.mp4")
          ? Promise.resolve(Response.json({ duration: 73, poster }))
          : originalFetch(input, init),
      );
    const session = cdp();
    const paused = vi.fn<(event: { networkId?: string }) => void>();
    const failed = vi.fn();
    session.on("Fetch.requestPaused", paused);
    session.on("Network.loadingFailed", failed);
    await session.send("Network.enable");
    try {
      await session.send("Fetch.enable", { patterns: [{ urlPattern: "*/pending-video.mp4" }] });
      await using screen = await render(
        <StrictMode>
          <MediaVideoPlayer
            src="/api/assets/signed/pending-video.mp4"
            label="clip"
            className="w-full"
            revision="file-1"
          />
        </StrictMode>,
      );
      const play = screen.getByRole("button", { name: "Play clip" });
      await expect.element(screen.getByText("1:13")).toBeVisible();
      expect(screen.container.querySelector("video")?.poster).toBe(poster);
      expect(screen.container.querySelector("video[src]")).toBeNull();
      expect(paused).not.toHaveBeenCalled();
      await play.click();
      await vi.waitFor(() => expect(paused).toHaveBeenCalledTimes(1));
      const requestId = paused.mock.calls[0]![0].networkId;
      expect(requestId).toBeDefined();
      await screen.rerender(
        <StrictMode>
          <MediaVideoPlayer
            src="/renewed-video.mp4"
            label="clip"
            className="w-full"
            revision="file-1"
          />
        </StrictMode>,
      );
      await expect
        .element(screen.getByLabelText("clip"))
        .toHaveAttribute("src", "/api/assets/signed/pending-video.mp4");
      await screen.unmount();
      await vi.waitFor(() =>
        expect(failed).toHaveBeenCalledWith(expect.objectContaining({ requestId, canceled: true })),
      );
    } finally {
      session.off("Fetch.requestPaused", paused);
      session.off("Network.loadingFailed", failed);
      await session.send("Fetch.disable");
      await session.send("Network.disable");
    }
  });

  it("takes a phone video's own shape, up to the tallest it may be", async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 270;
    canvas.height = 580;
    const poster = canvas.toDataURL("image/jpeg");
    using _preview = vi
      .spyOn(window, "fetch")
      .mockImplementation(() => Promise.resolve(Response.json({ duration: 5, poster })));
    await using screen = await render(
      <div style={{ width: 600 }}>
        <MediaVideoPlayer src="/api/assets/signed/phone.mov" label="phone" maxHeight="290px" />
      </div>,
    );
    const size = () => {
      const { width, height } = screen.container.querySelector("button")!.getBoundingClientRect();
      return [Math.round(width), Math.round(height)];
    };
    await vi.waitFor(() => expect(size()).toEqual([135, 290]));
    await screen.rerender(
      <div style={{ width: 100 }}>
        <MediaVideoPlayer src="/api/assets/signed/phone.mov" label="phone" maxHeight="290px" />
      </div>,
    );
    expect(size()).toEqual([100, 215]);
  });

  it("does not fetch changed file contents until the user plays the new revision", async () => {
    const session = cdp();
    await session.send("Fetch.enable", { patterns: [{ urlPattern: "*/asset/*/clip.mp4" }] });
    try {
      const player = (id: string, revision: string) => (
        <MediaVideoPlayer
          src={`/asset/${id}/clip.mp4`}
          label="clip"
          className="w-full"
          revision={revision}
        />
      );
      await using screen = await render(player("first", "file-1"));
      await screen.rerender(player("renewed", "file-1"));
      await screen.getByRole("button", { name: "Play clip" }).click();
      await expect
        .element(screen.getByLabelText("clip"))
        .toHaveAttribute("src", "/asset/renewed/clip.mp4");
      const video = screen.container.querySelector("video")!;
      video.dispatchEvent(new Event("play"));
      await screen.rerender(player("changed", "file-2"));
      expect(video.getAttribute("src")).toBe("/asset/renewed/clip.mp4");
      video.dispatchEvent(new Event("error"));
      await expect.element(screen.getByRole("button", { name: "Play clip" })).toBeEnabled();
      expect(screen.container.querySelector("video[src]")).toBeNull();
    } finally {
      await session.send("Fetch.disable");
    }
  });
});
