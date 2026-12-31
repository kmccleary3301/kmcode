import { encodeSpeechWav } from "@t3tools/shared/speech";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AudioPreview } from "./AudioPreview";
import { InlineAudioPreview } from "./InlineAudioPreview";

describe("AudioPreview", () => {
  it("adjusts and restores the full viewer volume without starting a download", async () => {
    await using screen = await render(<AudioPreview src="/sample.wav" name="sample.wav" />);
    const audio = screen.container.querySelector("audio")!;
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
      await expect.element(screen.getByText("−0:12")).toBeVisible();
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

  it("plays a draft at the selected speed, seeks, and pauses without resetting", async () => {
    const file = new File([encodeSpeechWav(new Float32Array(16_000 * 15))], "Voice.wav", {
      type: "audio/wav",
    });
    await using screen = await render(
      <InlineAudioPreview file={file} name={file.name} voiceDuration={15} />,
    );
    const audio = screen.container.querySelector("audio")!;
    await userEvent.selectOptions(screen.getByRole("combobox"), "1.5");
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
