import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { msg, useGT, useMessages } from "gt-react";
import { MicIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, type PointerEvent } from "react";

import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VoiceLevelLine } from "./VoiceLevelLine";
import { VoiceInputPill } from "./VoiceInputPill";
import { m, type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import {
  useRetainedVoiceInputSession,
  useVoiceInputSessionActivity,
  useVoiceInputSessionSnapshot,
} from "~/speech/voiceInputSession";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type DownloadProgress = { downloaded: number; total: number } | null;

const keepFocus = (event: PointerEvent) => event.preventDefault();

/** One short status line per phase; also mirrored into the preview annotation editor. */
export function resolveSpeechPresentation(
  state: VoiceInputState,
  progress: DownloadProgress,
  resolve: MessageResolver = m,
): { status: string | null; active: boolean } {
  switch (state.phase) {
    case "idle":
      return { status: null, active: false };
    case "error":
      return { status: state.error ?? resolve(msg("Voice input failed")), active: false };
    case "preparing":
      return {
        status: progress
          ? resolve(
              msg`Downloading model ${{
                percent: speechModelDownloadPercent(
                  progress.downloaded,
                  Math.max(1, progress.total),
                ),
              }}%`,
            )
          : resolve(msg("Starting…")),
        active: true,
      };
    case "recording":
      return {
        status: resolve(msg({ context: "voice input status" })`Recording`),
        active: true,
      };
    case "transcribing":
      return { status: resolve(msg("Transcribing…")), active: true };
    case "post-processing":
      return { status: resolve(msg("Cleaning up…")), active: true };
  }
}

/** The recording-stop square, the same shape as the composer's Interrupt glyph. */
export function StopGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="currentColor"
      aria-hidden="true"
      className="size-3 text-destructive"
    >
      <rect x="2" y="2" width="8" height="8" rx="1.5" />
    </svg>
  );
}

type SpeechControlsProps = {
  state: VoiceInputState;
  rawAudio?: boolean | undefined;
  shortcutLabel?: string | null | undefined;
  disabled?: boolean | undefined;
  /** Compact matches the `xs` buttons beside text-field editors. */
  size?: "default" | "compact" | undefined;
  /**
   * Errors, a model download and transcript cleanup report in `ComposerSpeechNotice`, floating
   * beside this control, so the control keeps one size in every state.
   */
  floatingStatus?: boolean | undefined;
  /** A first-use model download in progress: the mic waits as a spinner until it ends. */
  download?: DownloadProgress | undefined;
  onStart(): void;
  onStop(): void;
  onHold?: () => { release(): void; cancel(): void };
  /** Called when the pointer or focus reaches the idle mic, so the model loads before a press. */
  onPrewarm?: (() => void) | undefined;
};

/**
 * The one dictation control: a mic that becomes Stop while it records and a spinner while
 * dictation starts or the transcript is on its way. It never moves or grows.
 */
function ComposerSpeechButton(props: SpeechControlsProps) {
  const gt = useGT();
  const m = useMessages();
  const { phase } = props.state;
  const hold = useRef<ReturnType<NonNullable<SpeechControlsProps["onHold"]>> | null>(null);
  const press = useRef<{ pointer: number; started: number } | null>(null);
  const suppressClick = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- never leave a pointer-owned recording running if the button disappears
  useEffect(() => () => hold.current?.cancel(), []);
  if (phase === "error" && !props.floatingStatus) return null;
  const download = props.rawAudio ? null : (props.download ?? null);
  const recording = phase === "recording";
  // With its notice floating, a failed dictation leaves the mic ready to record again.
  const idle = (phase === "idle" || phase === "error") && download === null;
  // A failed transcription keeps its audio, so the next press retries it instead of recording.
  const retries =
    !props.rawAudio && phase === "error" && props.state.errorCode === "transcription-failed";
  const label = idle
    ? retries
      ? gt`Retry transcription`
      : props.rawAudio
        ? gt`Record audio`
        : gt`Start voice input`
    : recording
      ? gt`Stop voice input`
      : phase === "transcribing" && props.rawAudio
        ? gt`Saving…`
        : (resolveSpeechPresentation(
            download ? { ...props.state, phase: "preparing" } : props.state,
            download,
            m,
          ).status ?? "");
  const showsShortcut = (idle || recording) && props.shortcutLabel;
  const onPress = (event: PointerEvent<HTMLButtonElement>) => {
    keepFocus(event);
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    if (!props.onHold || !idle || props.disabled || retries) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { pointer: event.pointerId, started: performance.now() };
    hold.current = props.onHold();
    suppressClick.current = true;
  };
  const endPress = (event: PointerEvent<HTMLButtonElement>) => {
    if (press.current?.pointer !== event.pointerId) return;
    const duration = performance.now() - press.current.started;
    press.current = null;
    const capture = hold.current;
    hold.current = null;
    if (event.type !== "pointerup") capture?.cancel();
    else if (duration >= 300) capture?.release();
  };

  return (
    <SharedTooltipTrigger
      side={idle ? "top" : "left"}
      render={
        <Button
          type="button"
          size={props.size === "compact" ? "icon-xs" : "icon-sm"}
          variant={recording ? "secondary" : "ghost"}
          aria-label={label}
          aria-busy={!idle && !recording ? true : undefined}
          aria-disabled={!idle && !recording ? true : undefined}
          disabled={idle && props.disabled}
          onPointerDown={onPress}
          onPointerUp={endPress}
          onPointerCancel={endPress}
          onLostPointerCapture={endPress}
          onPointerEnter={idle ? props.onPrewarm : undefined}
          onFocus={idle ? props.onPrewarm : undefined}
          onClick={(event) => {
            if (event.detail && suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            if (recording) props.onStop();
            else if (idle && !props.disabled) props.onStart();
          }}
        />
      }
      label={
        <>
          <div>
            {label}
            {showsShortcut ? ` (${props.shortcutLabel})` : ""}
          </div>
          {recording ? <div>{gt`Esc discards the recording`}</div> : null}
        </>
      }
    >
      {idle ? <MicIcon /> : recording ? <StopGlyph /> : <Spinner aria-hidden size="sm" />}
    </SharedTooltipTrigger>
  );
}

/** Every dictation state for one editor: the mic, its error, and Skip while a transcript is cleaned up. */
export function ComposerSpeechControls(
  props: SpeechControlsProps & { onCancel(): void; onSkipPostProcessing(): void },
) {
  const gt = useGT();
  if (props.floatingStatus) return <ComposerSpeechButton {...props} />;
  if (props.state.phase === "error") {
    return (
      <VoiceInputErrorPill
        size={props.size}
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    );
  }
  return (
    <>
      {props.state.phase !== "post-processing" ? null : (
        <Button
          type="button"
          size={props.size === "compact" ? "xs-pill" : "sm-pill"}
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      )}
      <ComposerSpeechButton {...props} />
    </>
  );
}

/** A first-use model download, reported where the mic sits until dictation can start. */
function ComposerSpeechDownload(props: {
  progress: NonNullable<DownloadProgress>;
  onCancel(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { status } = resolveSpeechPresentation(
    { phase: "preparing", error: null, errorAction: null },
    props.progress,
    m,
  );
  return (
    <VoiceInputPill>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm-pill"
            variant="ghost"
            aria-label={gt`Cancel download`}
            onPointerDown={keepFocus}
            onClick={props.onCancel}
            className="shrink-0"
          />
        }
        label={gt`Cancel download`}
      >
        <XIcon />
      </SharedTooltipTrigger>
      <div role="status" className="flex min-w-0 items-center gap-2 pe-2.5">
        <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
        <span className="min-w-0 truncate text-sm text-muted-foreground">{status}</span>
      </div>
    </VoiceInputPill>
  );
}

/**
 * Only this line subscribes to recognition revisions. The canvas receives levels directly,
 * so neither a new word nor a meter tick re-renders the draft or the conversation.
 */
export function ComposerDictationLevel(props: {
  ownerKey: string;
  live: boolean;
  /** The main editor can grow; floating and compact fields have bounded space. */
  size?: "row" | "pill" | "compact";
}) {
  const { session } = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  const gt = useGT();
  const messages = useMessages();
  const { target, state } = useVoiceInputSessionSnapshot(session);
  const owns = session !== null && target?.ownerKey === props.ownerKey;
  const preview = useVoiceInputSessionActivity(
    session,
    props.ownerKey,
    (activity) => activity.preview,
  );
  const hasWords = Boolean(preview?.committed || preview?.tentative);
  const pill = props.size === "pill";
  const compact = props.size === "compact" || pill;
  if (!owns) return null;
  const raw = Boolean(target.attachRecording);
  const placeholder = raw
    ? props.live
      ? gt`Recording audio…`
      : gt`Saving…`
    : props.live
      ? gt`Listening…`
      : resolveSpeechPresentation(state, null, messages).status;
  return (
    <div
      data-slot="dictation-preview"
      className={cn(
        "flex w-full min-w-0 items-end gap-3 text-foreground transition-opacity duration-150 ease-disclosure starting:opacity-0",
        compact ? "max-h-full text-sm leading-5" : "py-1 text-base leading-6",
      )}
    >
      <div
        dir="auto"
        aria-live="off"
        className={cn(
          "min-w-0 flex-1 self-center overflow-hidden pe-1",
          pill ? "max-h-5 whitespace-nowrap" : compact ? "max-h-10" : "max-h-24",
          // Anchor the latest words even when the field resizes between revisions.
          hasWords ? "flex justify-end" : "truncate text-muted-foreground",
          hasWords && !pill && "flex-col whitespace-pre-wrap [overflow-wrap:anywhere]",
        )}
      >
        {hasWords && preview ? (
          <span className="min-w-full shrink-0 transition-opacity duration-150 ease-disclosure starting:opacity-0">
            {preview.committed}
            <span className="text-foreground/70">{preview.tentative}</span>
            {props.live ? (
              <span
                aria-hidden
                className="relative inline-block h-[1em] w-0 translate-y-[0.13em] after:absolute after:inset-y-0 after:start-0.5 after:w-[1.5px] after:rounded-full after:bg-primary"
              />
            ) : null}
          </span>
        ) : (
          placeholder
        )}
      </div>
      <VoiceLevelLine
        subscribe={props.live ? session.subscribeLevel : undefined}
        history={session.getLevelHistory()}
        fadeEdges
        className={cn(
          "shrink-0 text-foreground/90 transition-opacity duration-150 ease-disclosure",
          compact ? "h-5 w-[min(30%,4.75rem)]" : "mb-0.5 h-5 w-[min(30%,6rem)]",
          !props.live && "opacity-45",
        )}
      />
    </div>
  );
}

/**
 * The level meter for a draft that already had text when dictation began. It floats above the
 * composer, so the text stays readable while its transcript is on the way.
 */
export function ComposerDictationLevelPill(props: { ownerKey: string; live: boolean }) {
  return (
    // The capsule is translucent; this backs it so the conversation under it does not show through.
    <div className="w-[min(100%,22rem)] rounded-full bg-popover px-3.5 py-2 shadow-md ring-1 ring-border">
      <ComposerDictationLevel size="pill" ownerKey={props.ownerKey} live={props.live} />
    </div>
  );
}

/**
 * Silence is not a failure: its note is quiet and clears itself. True while `state` is that note,
 * which `onDismiss` ends after a moment.
 */
export function useQuietNoSpeech(state: VoiceInputState, onDismiss: () => void): boolean {
  const heardNothing = state.phase === "error" && state.errorCode === "no-speech";
  const dismiss = useEffectEvent(onDismiss);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer clears the "no speech" note
  useEffect(() => {
    if (!heardNothing) return;
    const timer = window.setTimeout(dismiss, 2_500);
    return () => window.clearTimeout(timer);
  }, [heardNothing]);
  return heardNothing;
}

/**
 * What dictation has to say while its control stays put: a failure and how to recover, a model
 * download with its cancel, or transcript cleanup with Skip. Null when there is nothing to say.
 */
export function ComposerSpeechNotice(props: {
  state: VoiceInputState;
  download: DownloadProgress;
  disabled?: boolean;
  onStart(): void;
  onCancel(): void;
  onCancelDownload(): void;
  onSkipPostProcessing(): void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { phase } = props.state;
  const heardNothing = useQuietNoSpeech(props.state, props.onCancel);

  const content =
    phase === "idle" && props.download ? (
      <ComposerSpeechDownload progress={props.download} onCancel={props.onCancelDownload} />
    ) : heardNothing ? (
      <VoiceInputPill>
        <span role="status" className="px-3 text-sm text-muted-foreground">
          {gt`No speech heard`}
        </span>
      </VoiceInputPill>
    ) : phase === "error" ? (
      <VoiceInputErrorPill
        error={props.state.error}
        errorAction={props.state.errorAction}
        errorCode={props.state.errorCode}
        disabled={props.disabled ?? false}
        cancelShortcutLabel="Esc"
        onRetry={props.onStart}
        onDismiss={props.onCancel}
      />
    ) : phase === "post-processing" ? (
      <VoiceInputPill>
        <div role="status" className="flex min-w-0 items-center gap-2 ps-3">
          <Spinner aria-hidden size="sm" tone="muted" className="shrink-0" />
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            {resolveSpeechPresentation(props.state, null, m).status}
          </span>
        </div>
        <Button
          type="button"
          size="sm-pill"
          variant="ghost"
          onPointerDown={keepFocus}
          onClick={props.onSkipPostProcessing}
          className="shrink-0"
        >
          {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
        </Button>
      </VoiceInputPill>
    ) : null;
  // The capsules are translucent; this backs them so text under the notice does not show through.
  return content ? (
    <div className="absolute end-0 bottom-full z-20 mb-2 w-max max-w-[min(22rem,100%)] rounded-full bg-popover shadow-lg">
      {content}
    </div>
  ) : null;
}
