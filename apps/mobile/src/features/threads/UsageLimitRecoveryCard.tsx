import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  limitRecoveryOwnsSnooze,
  threadLimitNoticeResetAt,
} from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_USAGE_URL,
  CHATGPT_WORKSPACE_ADMIN_REQUEST,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import * as Clipboard from "expo-clipboard";
import { useMessages, useGT } from "gt-react-native";

import { useState } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RaisedSurface } from "../../components/ui/RaisedSurface";
import { FADE_IN, PANEL_EXITING } from "../../components/ui/Motion";
import { useDeadlinePassed, useNowAfter } from "../../lib/clock";
import { notifyClipboardWriteStart } from "../../lib/clipboardWriteObserver";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export function UsageLimitRecoveryCard({
  thread,
  environmentId,
}: {
  thread: EnvironmentThreadShell;
  environmentId: EnvironmentId;
}) {
  const m = useMessages();
  const gt = useGT();
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runId = thread.latestRun?.runId;
  const recovery = thread.limitRecovery;
  const nowMs = useNowAfter(thread.snoozedUntil ? Date.parse(thread.snoozedUntil) : null);
  const resetAt = threadLimitNoticeResetAt(thread, nowMs);
  const canSchedule =
    thread.settledOverride !== "settled" &&
    resetAt !== null &&
    Date.parse(resetAt) >
      Date.parse(
        thread.latestRun?.completedAt ?? thread.latestRun?.requestedAt ?? thread.updatedAt,
      );
  const resetPassed = useDeadlinePassed(resetAt === null ? null : Date.parse(resetAt));
  const scheduled =
    recovery?.runId === runId && recovery?.resetAt === resetAt && recovery?.autoResume;
  const displayAt =
    canSchedule &&
    scheduled &&
    resetAt &&
    thread.snoozedUntil &&
    Date.parse(thread.snoozedUntil) > Date.parse(resetAt)
      ? thread.snoozedUntil
      : resetAt;
  const displayPassed = useDeadlinePassed(displayAt === null ? null : Date.parse(displayAt));
  const [copied, setCopied] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const code = thread.runtime?.lastErrorCode;
  // OpenAI's partner guidelines specify the ChatGPT notice and its action.
  const workspaceLimit = code === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || code === CHATGPT_USAGE_LIMIT_CODE;
  if (
    thread.runtime?.status !== "failed" ||
    // Older servers report ChatGPT sharing limits as provider errors.
    (thread.runtime.lastErrorClass !== "usage_limit" && !chatGptLimit) ||
    !runId
  )
    return null;
  const resumes = canSchedule && scheduled;
  const resumesUpcoming = resumes && !displayPassed;
  const isRetry = resetAt !== (thread.runtime.usageLimitResetAt ?? null);
  const retryPending = displayPassed && isRetry;
  const shownAt = resumesUpcoming ? displayAt : resetAt;
  const resetDate = shownAt
    ? new Date(shownAt).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : null;
  const resetText = retryPending
    ? gt`Waiting to retry.`
    : resetDate === null
      ? null
      : resumesUpcoming
        ? gt`Resumes ${{ date: resetDate }}.`
        : resetPassed
          ? gt`Reset ${{ date: resetDate }}.`
          : gt`Resets ${{ date: resetDate }}.`;
  const snoozed =
    limitRecoveryOwnsSnooze({
      runId,
      resetAt,
      recovery,
      snoozedUntil: thread.snoozedUntil,
    }) && !resetPassed;
  async function toggle(action: "resume" | "snooze") {
    if (!resetAt || !runId || !canSchedule) return;
    if (action === "snooze" && !snoozed && Date.parse(resetAt) <= Date.now()) {
      setError(gt`The reset time has passed. Retry the thread manually.`);
      return;
    }
    setPending(true);
    setError(null);
    const result = await updateMetadata({
      environmentId,
      input: {
        threadId: thread.id,
        limitRecovery: {
          runId,
          resetAt,
          ...(action === "resume" ? { autoResume: !scheduled } : { snooze: !snoozed }),
        },
      },
    });
    setPending(false);
    if (AsyncResult.isFailure(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(errorDisplayMessage(cause, m) ?? gt`Could not change limit recovery.`);
    }
  }
  const action = workspaceLimit
    ? {
        label: gt`Copy request for admin`,
        run: () => {
          setError(null);
          setCopied(false);
          setActionPending(true);
          notifyClipboardWriteStart();
          void Clipboard.setStringAsync(CHATGPT_WORKSPACE_ADMIN_REQUEST)
            .then(
              () => setCopied(true),
              () => setError(gt`Could not copy the request. Try again.`),
            )
            .finally(() => setActionPending(false));
        },
      }
    : {
        label: gt`Manage usage`,
        run: () => {
          setError(null);
          setActionPending(true);
          void tryOpenExternalUrl(CHATGPT_USAGE_URL)
            .then((opened) => {
              if (!opened)
                setError(gt`Could not open ChatGPT. Go to chatgpt.com → Settings → Usage.`);
            })
            .finally(() => setActionPending(false));
        },
      };
  const detail = workspaceLimit
    ? copied
      ? gt`Request copied. Send it to your workspace admin.`
      : gt`You've reached your workspace's limit for using your ChatGPT plan in other apps. Copy a request to ask your workspace admin for increased usage limits.`
    : (resetText ??
      (chatGptLimit
        ? gt`Review your usage settings in ChatGPT.`
        : gt`The provider did not report a reset time. Retry manually when your limit is available.`));
  return (
    <Animated.View entering={FADE_IN} exiting={PANEL_EXITING}>
      <RaisedSurface
        floating
        accessibilityRole={chatGptLimit ? "alert" : undefined}
        className="mx-3 mb-2 gap-3 p-4"
      >
        <View className="gap-1">
          <View className="flex-row items-center gap-2">
            {chatGptLimit ? <ProviderIcon provider="codex" size={16} /> : null}
            <Text className="min-w-0 flex-1 font-t3-medium text-base text-foreground">
              {chatGptLimit ? gt`ChatGPT usage limit reached` : gt`Usage limit reached`}
            </Text>
          </View>
          <Text className="font-sans text-sm text-foreground-muted">{detail}</Text>
          {workspaceLimit && isRetry && resumes && resetText !== null ? (
            <Text className="font-sans text-sm text-foreground-muted">{resetText}</Text>
          ) : null}
        </View>
        {chatGptLimit || canSchedule ? (
          <View className="gap-1">
            {canSchedule ? (
              <View className="flex-row flex-wrap items-center gap-2">
                <View className="min-w-0 grow">
                  <Button
                    tone="secondary"
                    label={snoozed ? gt`Wake now` : gt`Snooze until reset`}
                    disabled={pending || (!snoozed && resetPassed)}
                    onPress={() => void toggle("snooze")}
                  />
                </View>
                <View className="min-w-0 grow">
                  <Button
                    tone={scheduled ? "secondary" : "primary"}
                    label={
                      scheduled
                        ? gt`Cancel auto-resume`
                        : resetPassed
                          ? gt`Resume now`
                          : gt`Resume at reset`
                    }
                    disabled={pending}
                    onPress={() => void toggle("resume")}
                  />
                </View>
              </View>
            ) : null}
            {chatGptLimit ? (
              <Button
                tone={canSchedule ? "quiet" : "secondary"}
                label={action.label}
                disabled={actionPending}
                onPress={action.run}
              />
            ) : null}
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" className="font-sans text-sm text-danger-foreground">
            {error}
          </Text>
        ) : null}
      </RaisedSurface>
    </Animated.View>
  );
}
