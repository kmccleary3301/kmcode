import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useOwnerWindow } from "~/lib/ownerWindow";
import {
  createVoiceMeter,
  probeLiveVoice,
  startLiveVoice,
  type LiveVoiceMode,
  type LiveVoicePhase,
} from "~/speech/liveVoice";
import { useLiveVoicePreferences } from "~/speech/liveVoicePreferences";
import { acquireLiveVoice } from "~/speech/voiceInputSession";
import { useIsClientHostEnvironment } from "~/state/clientHostEnvironment";
import { usePreparedConnection } from "~/state/session";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { VoiceLevelLine } from "./VoiceLevelLine";

type Props = {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  disabled: boolean;
  beginDictation: () => (text: string) => void;
};

export function LiveVoiceControl(props: Props) {
  const [preferences] = useLiveVoicePreferences();
  const prepared = Option.getOrNull(usePreparedConnection(props.environmentId));
  const local = useIsClientHostEnvironment(props.environmentId);
  if (!prepared || preferences.engine === "off") return null;
  return (
    <LiveVoiceMenu
      {...props}
      prepared={prepared}
      hostMic={local && !!window.desktopBridge}
      voice={preferences.engine === "custom" ? preferences.voice : ""}
      quickStart={preferences.quickStart}
    />
  );
}

export function LiveVoiceMenu(
  props: Props & {
    prepared: PreparedConnection;
    hostMic: boolean;
    voice: string;
    quickStart: boolean;
  },
) {
  const gt = useGT();
  const view = useOwnerWindow();
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState<{ live: boolean; dictation: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<LiveVoiceMode | null>(null);
  const [phase, setPhase] = useState<LiveVoicePhase>("connecting");
  const [muted, setMuted] = useState(false);
  const [silent, setSilent] = useState(false);
  const [words, setWords] = useState<{
    role: "user" | "assistant";
    text: string;
    final: boolean;
  } | null>(null);
  const [meter] = useState(createVoiceMeter);
  const call = useRef<ReturnType<typeof startLiveVoice> | null>(null);
  const release = useRef<(() => void) | null>(null);
  const probe = useRef<AbortController | null>(null);
  const lastTap = useRef(-Infinity);
  const pendingStart = useRef(false);
  const canCall =
    typeof RTCPeerConnection !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  const reset = useStableCallback(() => {
    probe.current?.abort();
    probe.current = null;
    pendingStart.current = false;
    call.current?.cancel();
    call.current = null;
    release.current?.();
    release.current = null;
  });
  const cancel = useStableCallback(() => {
    reset();
    setMode(null);
    setOpen(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tear down the physical microphone on owner loss, navigation or an explicit Escape
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !call.current || event.defaultPrevented) return;
      event.preventDefault();
      cancel();
    };
    view.addEventListener("keydown", keydown);
    view.addEventListener("pagehide", cancel);
    return () => {
      view.removeEventListener("keydown", keydown);
      view.removeEventListener("pagehide", cancel);
      reset();
    };
  }, [view, reset, cancel]);

  const start = useStableCallback((next: LiveVoiceMode) => {
    if (props.disabled || call.current || (next === "dictation" && !props.hostMic)) return;
    release.current = acquireLiveVoice();
    if (!release.current) return;
    const commit = next === "dictation" ? props.beginDictation() : undefined;
    setMode(next);
    setPhase("connecting");
    setWords(null);
    setError(null);
    setMuted(false);
    setSilent(false);
    meter.history.fill(0);
    call.current = startLiveVoice({
      prepared: props.prepared,
      threadId: props.threadId,
      mode: next,
      voice: props.voice,
      meter,
      onPhase: setPhase,
      onWords: (role, text, final) => setWords({ role, text, final }),
      onEnd: (result) => {
        call.current = null;
        release.current?.();
        release.current = null;
        setMode(null);
        setError(result.error ?? null);
        setOpen(!!result.error);
        if (result.draft) commit?.(result.draft);
      },
    });
  });
  const show = () => {
    setOpen(true);
    if (call.current || probe.current) return;
    setError(null);
    setAvailable(null);
    const controller = new AbortController();
    probe.current = controller;
    const unavailable = () => {
      if (controller.signal.aborted) return;
      probe.current = null;
      pendingStart.current = false;
      setError(gt`Live needs an active OMP session. Send a message in this thread first.`);
    };
    void probeLiveVoice(props, controller.signal, (event) => {
      if (controller.signal.aborted) return;
      if (event.type !== "available") return unavailable();
      probe.current = null;
      setAvailable(event);
      if (pendingStart.current && event.live && canCall) start("conversation");
      pendingStart.current = false;
    }).catch(unavailable);
  };
  const labels = {
    connecting: gt`Connecting…`,
    listening: gt`Listening`,
    working: gt`Working`,
    speaking: gt`Speaking`,
    muted: gt`Muted`,
    error: gt`Voice disconnected`,
  };
  const label = muted ? gt`Muted` : labels[phase];
  const inCall = mode === "conversation";
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        if (next) return show();
        if (details.reason === "escape-key") return cancel();
        if (
          details.reason === "trigger-press" &&
          !mode &&
          props.quickStart &&
          details.event instanceof MouseEvent &&
          details.event.detail !== 0 &&
          performance.now() - lastTap.current < 340
        ) {
          lastTap.current = -Infinity;
          if (probe.current) pendingStart.current = true;
          else if (available?.live && canCall) start("conversation");
          return;
        }
        if (!mode) reset();
        setOpen(false);
      }}
    >
      <PopoverTrigger
        disabled={props.disabled && !mode}
        aria-label={mode ? label : gt`Live voice`}
        onPointerDown={() => {
          if (!open) lastTap.current = performance.now();
        }}
        render={
          <Button type="button" size="icon-sm" variant={mode ? "secondary" : "ghost-muted"} />
        }
      >
        {mode && !muted ? (
          <VoiceLevelLine
            history={meter.history}
            subscribe={meter.subscribe}
            className="h-4 w-5 text-primary"
          />
        ) : muted && mode ? (
          <MicOffIcon />
        ) : (
          <AudioLinesIcon />
        )}
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="end"
        sideOffset={10}
        width="md"
        className="max-w-[calc(100vw-2rem)]"
      >
        <div className="flex items-center gap-2">
          <PopoverTitle className="shrink-0">{mode ? label : gt`Live voice`}</PopoverTitle>
          {mode ? (
            <VoiceLevelLine
              history={meter.history}
              subscribe={meter.subscribe}
              fadeEdges
              className="h-6 flex-1 text-primary"
            />
          ) : null}
        </div>
        {mode ? (
          <>
            {words && (
              <div className="mt-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
                <div className="text-xs text-muted-foreground">
                  {words.role === "user" ? gt`You` : gt`Assistant`}
                </div>
                <div
                  key={words.role}
                  ref={(node) => {
                    if (node) node.scrollTop = node.scrollHeight;
                  }}
                  className="max-h-28 overflow-auto whitespace-pre-wrap text-foreground/70 transition-colors duration-150 data-final:text-foreground motion-reduce:transition-none"
                  data-final={words.final || undefined}
                >
                  {words.text}
                </div>
              </div>
            )}
            <div className="mt-4 flex items-center gap-1">
              {inCall ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-pressed={muted}
                    aria-label={muted ? gt`Unmute microphone` : gt`Mute microphone`}
                    onClick={() => {
                      call.current?.mute(!muted);
                      setMuted(!muted);
                    }}
                  >
                    {muted ? <MicOffIcon /> : <MicIcon />}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-pressed={silent}
                    aria-label={silent ? gt`Enable speaker` : gt`Silence speaker`}
                    onClick={() => {
                      call.current?.silence(!silent);
                      setSilent(!silent);
                    }}
                  >
                    {silent ? <VolumeXIcon /> : <Volume2Icon />}
                  </Button>
                </>
              ) : (
                <Button type="button" variant="ghost" size="sm" onClick={cancel}>
                  <XIcon />
                  {gt`Discard`}
                </Button>
              )}
              <Button
                type="button"
                className="ms-auto"
                size="sm-pill"
                variant={inCall ? "destructive-outline" : "default"}
                disabled={!inCall && phase !== "listening"}
                onClick={() => call.current?.stop()}
              >
                {inCall ? (
                  <>
                    <PhoneOffIcon />
                    {gt`End call`}
                  </>
                ) : (
                  gt`Insert text`
                )}
              </Button>
            </div>
          </>
        ) : error ? (
          <div className="mt-2 text-sm text-muted-foreground" role="alert">
            {error}
          </div>
        ) : !available ? (
          <div
            role="status"
            className="mt-2 text-sm text-muted-foreground"
          >{gt`Checking OMP…`}</div>
        ) : (
          <>
            <p className="mt-2 text-sm text-muted-foreground">
              {available.live && canCall
                ? gt`OMP sends audio and thread context to its voice provider. Calls can use your allowance and start work here.`
                : gt`Live is unavailable. Use the microphone to dictate into your draft.`}
            </p>
            {props.hostMic && available.dictation && (
              <p className="mt-2 text-sm text-muted-foreground">{gt`OMP dictation uses this computer’s microphone and the transcription service set in OMP. It only edits your draft.`}</p>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {props.hostMic && available.dictation && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={props.disabled}
                  onClick={() => start("dictation")}
                >
                  <MicIcon />
                  {gt`Dictate with OMP`}
                </Button>
              )}
              {available.live && canCall && (
                <Button
                  type="button"
                  size="sm-pill"
                  disabled={props.disabled}
                  onClick={() => start("conversation")}
                >
                  <AudioLinesIcon />
                  {gt`Start call`}
                </Button>
              )}
            </div>
          </>
        )}
      </PopoverPopup>
    </Popover>
  );
}
