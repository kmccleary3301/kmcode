import "~/index.css";
import { encodeSpeechWav } from "@t3tools/shared/speech";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AudioPreview } from "./AudioPreview";
import { InlineAudioPreview } from "./InlineAudioPreview";

describe("AudioPreview", () => {
  it("keeps a long filename out of the inline player and retains its accessible open action", async () => {
    const name = "An unusually long file name that should not displace the waveform.wav";
    const open = vi.fn();
    await using screen = await render(
      <div style={{ width: 230 }}>
        <AudioPreview compact name={name} src="/review.wav" onOpen={open} />
      </div>,
    );
    expect(screen.container.innerText).not.toContain(name);
    const rail = screen.getByRole("slider").element();
    expect(rail.getBoundingClientRect().width).toBeGreaterThan(60);
    await screen.getByRole("button", { name: `Preview ${name}` }).click();
    expect(open).toHaveBeenCalledOnce();
    expect(screen.container.querySelector("audio[src]")).toBeNull();
  });
  it("adjusts and restores the full viewer volume without starting a download", async () => {
    await using screen = await render(<AudioPreview src="/sample.wav" name="sample.wav" />);
    const audio = screen.container.querySelector("audio")!;
    expect(screen.container.innerText).not.toContain("sample.wav");
    await userEvent.click(screen.getByRole("slider", { name: "Volume" }));
    await vi.waitFor(() => expect(audio.volume).toBeCloseTo(0.5, 1));
    const level = audio.volume;
    await screen.getByRole("button", { name: "Mute" }).click();
    expect(audio.muted).toBe(true);
    await screen.getByRole("button", { name: "Unmute" }).click();
    expect(audio.muted).toBe(false);
    expect(audio.volume).toBe(level);
    expect(audio.hasAttribute("src")).toBe(false);
  });
  it("keeps history recordings off the network until Play and cancels playback on close", async () => {
    const originalFetch = window.fetch;
    using _preview = vi
      .spyOn(window, "fetch")
      .mockImplementation((input, init) =>
        String(input).includes("/api/media-preview/signed/pending-audio.mp3")
          ? Promise.resolve(Response.json({ duration: 12, peaks: [0.3, 0.6, 1, 0.45] }))
          : originalFetch(input, init),
      );
    const session = cdp();
    const paused = vi.fn<(event: { networkId?: string }) => void>();
    const failed = vi.fn();
    session.on("Fetch.requestPaused", paused);
    session.on("Network.loadingFailed", failed);
    await session.send("Network.enable");
    try {
      await session.send("Fetch.enable", { patterns: [{ urlPattern: "*/pending-audio.mp3" }] });
      await using screen = await render(
        <StrictMode>
          <InlineAudioPreview
            src="/api/assets/signed/pending-audio.mp3"
            name="Voice.wav"
            voiceDuration={11}
          />
        </StrictMode>,
      );
      const play = screen.getByRole("button", { name: "Play recording" });
      await expect.element(play).toBeEnabled();
      await expect.element(screen.getByText("0:12", { exact: true })).toBeVisible();
      const rail = screen.getByRole("slider");
      await userEvent.click(rail);
      await userEvent.keyboard("{Home}{ArrowRight}");
      await expect.element(rail).toHaveValue("5");
      expect(screen.container.querySelector("audio[src]")).toBeNull();
      expect(paused).not.toHaveBeenCalled();
      await play.click();
      await vi.waitFor(() => expect(paused).toHaveBeenCalledTimes(1));
      const requestId = paused.mock.calls[0]![0].networkId;
      expect(requestId).toBeDefined();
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

  it("seeks the overview and pans around the centered time without loading audio", async () => {
    await using screen = await render(
      <AudioPreview
        name="Interview.wav"
        src="/api/assets/signed/interview.wav"
        voice={{ duration: 90, peaks: [0, 0.6, 1, 0, 0.4, 0], remove: undefined }}
      />,
    );
    const slider = screen.getByRole("slider", { name: "Audio playback position" });
    const elapsed = () => Number(slider.element().getAttribute("value"));
    const pointer = async (from: number, to = from) => {
      const { x, y, width, height } = slider.element().getBoundingClientRect();
      for (const type of ["mousePressed", "mouseMoved", "mouseReleased"] as const) {
        await cdp().send("Input.dispatchMouseEvent", {
          type,
          x: x + width * (type === "mousePressed" ? from : to),
          y: y + height / 2,
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
        });
      }
    };
    await pointer(0.5);
    expect(elapsed()).toBeCloseTo(45, 0);
    await screen.getByRole("button", { name: "Zoom in" }).click();
    await pointer(0.75);
    expect(elapsed()).toBeCloseTo(52.5, 0);
    await pointer(0.25, 0.75);
    expect(elapsed()).toBeCloseTo(37.5, 0);
    await screen.getByRole("button", { name: "Zoom out" }).click();
    expect(elapsed()).toBeCloseTo(37.5, 0);
    await pointer(0.5, 0.25);
    expect(elapsed()).toBeCloseTo(22.5, 0);
    expect(screen.container.querySelector("audio[src]")).toBeNull();
  });

  it("plays a draft at the selected speed, seeks, and pauses without resetting", async () => {
    const file = new File([encodeSpeechWav(new Float32Array(16_000 * 15))], "Voice.wav", {
      type: "audio/wav",
    });
    await using screen = await render(
      <InlineAudioPreview file={file} name={file.name} voiceDuration={15} />,
    );
    const audio = screen.container.querySelector("audio")!;
    const expand = screen.getByRole("button", { name: "Audio preview" });
    await expand.click();
    await userEvent.selectOptions(screen.getByRole("combobox"), "1.5");
    await expand.click();
    expect(screen.container.querySelector("select")).toBeNull();
    await screen.getByRole("button", { name: "Play recording" }).click();
    await vi.waitFor(() => expect(audio.currentTime).toBeGreaterThan(0));
    expect(audio.playbackRate).toBe(1.5);
    await screen.getByRole("button", { name: "Pause recording" }).click();
    expect(audio.paused).toBe(true);
    await userEvent.click(screen.getByRole("slider"));
    await userEvent.keyboard("{Home}{ArrowRight}");
    await vi.waitFor(() => expect(audio.currentTime).toBeCloseTo(5));
    await screen.getByRole("button", { name: "Play recording" }).click();
    await vi.waitFor(() => expect(audio.currentTime).toBeGreaterThan(5));
  });
});
