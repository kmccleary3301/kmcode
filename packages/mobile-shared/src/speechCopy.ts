import { CLOUD_SPEECH_PROVIDER_NAMES, type CloudSpeechProvider } from "@t3tools/contracts/speech";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/** @public */
export function cloudSpeechDisclosure(
  provider: CloudSpeechProvider,
  environment: string,
  resolve: M = mFallback,
) {
  return provider === "openrouter"
    ? resolve(
        msg`After you stop, ${{ environment }} sends the recording to OpenRouter. OpenRouter chooses who runs your model. T3 requests zero data retention; your OpenRouter account may allow safety retention.`,
      )
    : resolve(
        msg`${{ environment }} sends your recording and enabled vocabulary hints to ${{ provider: CLOUD_SPEECH_PROVIDER_NAMES[provider] }}. Audio is sent after you stop unless you turn on streaming.`,
      );
}
