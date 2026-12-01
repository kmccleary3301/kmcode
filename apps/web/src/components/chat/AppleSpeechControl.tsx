import { CheckIcon, MicIcon, XIcon } from "lucide-react";

import type { AppleSpeechInput } from "../../speech/useAppleSpeechInput.ts";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

export function AppleSpeechControl({ input }: { readonly input: AppleSpeechInput }) {
  if (input.state.phase === "preparing" || input.state.phase === "transcribing") {
    return (
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={input.cancel}
          aria-label="Cancel dictation"
          title="Cancel dictation"
        >
          <Spinner aria-hidden="true" />
        </Button>
        <span className="sr-only" role="status">
          {input.state.phase === "preparing" ? "Preparing Apple Speech" : "Transcribing dictation"}
        </span>
      </div>
    );
  }

  if (input.state.phase === "recording") {
    return (
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={input.stop}
          aria-label="Finish dictation"
          title="Finish dictation"
        >
          <CheckIcon aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={input.cancel}
          aria-label="Cancel dictation"
          title="Cancel dictation"
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={input.start}
        aria-label={
          input.state.error ? "Retry Apple Speech dictation" : "Start Apple Speech dictation"
        }
        title={input.state.error ?? "Dictate with Apple Speech"}
      >
        <MicIcon aria-hidden="true" />
      </Button>
      {input.state.error ? (
        <span className="max-w-48 text-xs text-destructive" role="status">
          {input.state.error}
        </span>
      ) : null}
    </div>
  );
}
