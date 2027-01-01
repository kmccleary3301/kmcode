import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../../test/render";
import { LiveVoiceMenu } from "./LiveVoiceControl";
import { ComposerSpeechControls } from "./ComposerSpeechButton";
import "~/index.css";

const target = new BearerConnectionTarget({
  environmentId: EnvironmentId.make("remote-transcription"),
  label: "Laptop",
  connectionId: "remote",
});
const props = {
  prepared: {
    environmentId: target.environmentId,
    label: target.label,
    target,
    httpBaseUrl: "https://voice.example.test",
    socketUrl: "wss://voice.example.test/ws",
    httpAuthorization: { _tag: "Bearer" as const, token: "test" },
  },
  environmentId: target.environmentId,
  threadId: ThreadId.make("test-thread"),
  disabled: false,
  voice: "",
  quickStart: false,
};

function signaling() {
  let respond: ((event: unknown) => void) | undefined;
  let captureId = "";
  const sockets = new Set<EventTarget>();
  const tickets = new Set<string>();
  let sequence = 0;
  const network = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(new Request(input, init).url);
    if (!url.pathname.includes("/api/auth/websocket-ticket/"))
      throw new Error("Unexpected request");
    const ticket = `media-${++sequence}`;
    tickets.add(ticket);
    return Response.json({ ticket, expiresAt: "2030-01-01T00:00:00.000Z" });
  });
  const restore = stubGlobal(
    "WebSocket",
    class extends EventTarget {
      constructor(address: string) {
        super();
        const url = new URL(address);
        if (
          !tickets.delete(url.searchParams.get("wsTicket") ?? "") ||
          url.searchParams.get("mode") !== "omp"
        )
          throw new Error("Expected an unused voice ticket");
        sockets.add(this);
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
      send(text: string) {
        const command = JSON.parse(text);
        const emit = (event: unknown) =>
          queueMicrotask(() =>
            this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) })),
          );
        if (command.type === "probe") emit({ type: "available", live: true, dictation: true });
        if (command.type === "dictation_start") {
          respond = emit;
          captureId = command.captureId;
          emit({ type: "dictation_state", captureId, state: "recording" });
          emit({ type: "dictation_transcript", captureId, text: "a provisional word" });
        }
        if (command.type === "stop" && captureId)
          emit({ type: "dictation_end", captureId, text: "a final sentence" });
        if (command.type === "live_connect") {
          emit({ type: "live_phase", phase: "speaking" });
          emit({
            type: "live_transcript",
            role: "assistant",
            text: "I can hear you.",
            final: true,
            turn: 1,
          });
        }
      }
      close() {
        sockets.delete(this);
      }
    },
  );
  return {
    sockets,
    late: (foreign: boolean) =>
      respond?.({
        type: "dictation_end",
        captureId: foreign ? "someone-else" : captureId,
        text: "late",
      }),
    [Symbol.dispose]: () => {
      restore[Symbol.dispose]();
      network[Symbol.dispose]();
    },
  };
}
const button = (name: string) => page.getByRole("button", { name, exact: true });

it("keeps a tapped recording open and finishes a held press exactly once", async () => {
  const release = vi.fn();
  const cancel = vi.fn();
  const start = vi.fn(() => ({ release, cancel }));
  const toggle = vi.fn();
  await using screen = await render(
    <ComposerSpeechControls
      state={{ phase: "idle", error: null, errorAction: null }}
      onStart={toggle}
      onStop={toggle}
      onCancel={cancel}
      onSkipPostProcessing={vi.fn()}
      onHold={start}
    />,
  );
  const mic = screen.getByRole("button");
  await mic.click();
  expect(start).toHaveBeenCalledTimes(1);
  expect(release).not.toHaveBeenCalled();
  await mic.click({ delay: 360 });
  expect(start).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledOnce();
  expect(toggle).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

it.each(["insert", "discard", "wrong capture"])(
  "keeps provisional OMP words out of the draft: %s",
  async (action) => {
    using server = signaling();
    const commit = vi.fn();
    await using screen = await render(
      <LiveVoiceMenu {...props} hostMic beginDictation={() => commit} />,
    );
    await screen.getByRole("button", { name: "Live voice" }).click();
    await button("Dictate with OMP").click();
    await expect.element(page.getByText("a provisional word")).toBeVisible();
    expect(commit).not.toHaveBeenCalled();
    if (action === "wrong capture") {
      await act(() => server.late(true));
      await expect.element(page.getByRole("alert")).toBeVisible();
    } else await button(action === "insert" ? "Insert text" : "Discard").click();
    await act(() => server.late(false));
    if (action === "insert") expect(commit).toHaveBeenCalledExactlyOnceWith("a final sentence");
    else expect(commit).not.toHaveBeenCalled();
    expect(server.sockets.size).toBe(0);
  },
);

it.each([false, true])(
  "never offers a remote host mic, keeps the call while typing, and stops local capture on Escape (quick start: %s)",
  async (quickStart) => {
    using server = signaling();
    const context = new AudioContext();
    await using _cleanup = { [Symbol.asyncDispose]: () => context.close() };
    const stream = context.createMediaStreamDestination().stream;
    const track = stream.getAudioTracks()[0]!;
    using capture = vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(stream);
    const begin = vi.fn(() => vi.fn());
    await using screen = await render(
      <>
        <LiveVoiceMenu {...props} quickStart={quickStart} hostMic={false} beginDictation={begin} />
        <input aria-label="draft" />
      </>,
    );
    const trigger = screen.getByRole("button", { name: "Live voice" });
    if (quickStart) await trigger.dblClick();
    else {
      await trigger.click();
      await expect.element(button("Start call")).toBeVisible();
      await expect.element(button("Dictate with OMP")).not.toBeInTheDocument();
      expect(capture).not.toHaveBeenCalled();
      await button("Start call").click();
    }
    await expect.element(page.getByText("I can hear you.")).toBeVisible();
    await button("Mute microphone").click();
    expect(track.enabled).toBe(false);
    await button("Unmute microphone").click();
    expect(track.enabled).toBe(true);
    const draft = screen.getByRole("textbox");
    await draft.click();
    await draft.fill("still typing");
    expect(track.readyState).toBe("live");
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(track.readyState).toBe("ended"));
    await expect.element(draft).toHaveValue("still typing");
    expect(begin).not.toHaveBeenCalled();
    expect(server.sockets.size).toBe(0);
  },
);
