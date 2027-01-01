// oxlint-disable effecttsgo/global-timers -- each WebSocket owns its heartbeat and startup deadline.
import {
  SpeechConversationEvent,
  type SpeechConversationCommand,
} from "@t3tools/contracts/speechConversation";
import * as Schema from "effect/Schema";

export type {
  SpeechConversationCommand,
  SpeechConversationEvent,
} from "@t3tools/contracts/speechConversation";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SpeechConversationEvent));
type Start = Extract<SpeechConversationCommand, { threadId: string }>;

/** The ticket is single-use. A disconnect must never reconnect the microphone by itself. */
export function openSpeechConversation(input: {
  url: string;
  command: Start;
  signal: AbortSignal;
  onEvent: (event: SpeechConversationEvent) => void;
  createSocket?: (url: string) => WebSocket;
}) {
  const { signal, command, onEvent } = input;
  signal.throwIfAborted();
  const url = new URL(input.url);
  url.searchParams.set("mode", "omp");
  const socket = (input.createSocket ?? ((address) => new WebSocket(address)))(url.toString());
  let opened = false;
  let closed = false;
  let stopping = false;
  let connected = false;
  let lastResponse = performance.now();
  const started = lastResponse;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    signal.removeEventListener("abort", close);
    socket.close();
  };
  const fail = () => {
    if (closed) return;
    close();
    onEvent({ type: "error", message: "Voice connection lost." });
  };
  const send = (message: SpeechConversationCommand) => {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      fail();
    }
  };
  const heartbeat = setInterval(() => {
    const now = performance.now();
    if (now - lastResponse >= 30_000 || (!connected && now - started >= 45_000)) return fail();
    if (opened && !closed) send({ type: "ping" });
  }, 10_000);
  signal.addEventListener("abort", close, { once: true });
  socket.addEventListener("open", () => {
    if (closed) return;
    opened = true;
    send(command);
  });
  socket.addEventListener("message", ({ data }) => {
    if (closed) return;
    const decoded = decode(data);
    if (decoded._tag === "None") return fail();
    const event = decoded.value;
    lastResponse = performance.now();
    if (event.type === "pong") return;
    if (event.type === "error") {
      close();
      onEvent(event);
      return;
    }
    if (command.type === "probe") {
      if (event.type !== "available") return fail();
      close();
    } else if (command.type === "dictation_start") {
      if (!("captureId" in event) || event.captureId !== command.captureId) return fail();
      if (event.type === "dictation_state" && event.state === "recording") connected = true;
      if (event.type === "dictation_end") close();
    } else {
      if ("captureId" in event || event.type === "available") return fail();
      if (event.type === "connected") {
        if (connected) return fail();
        connected = true;
      }
      if (event.type === "live_end") close();
    }
    onEvent(event);
  });
  socket.addEventListener("error", fail);
  socket.addEventListener("close", fail);
  return {
    stop() {
      if (closed || stopping) return;
      stopping = true;
      if (!opened) return close();
      send({ type: "stop" });
    },
  };
}
