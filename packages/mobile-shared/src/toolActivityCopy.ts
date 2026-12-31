import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { fileDisplayName } from "./path.ts";
import { describeDynamicToolTitle, searchToolLabelParts } from "./toolActivity.ts";
import type { ToolMedia } from "./toolMedia.ts";

/** @public */
export function dynamicToolTitle(
  toolName: string | null | undefined,
  input: unknown,
  retainedTitle?: string | null,
  resolve: M = mFallback,
): string | undefined {
  const title = describeDynamicToolTitle(toolName, input, retainedTitle);
  switch (title?.kind) {
    case undefined:
      return undefined;
    case "title":
      return title.title;
    case "computer-use":
      return resolve(msg("Computer use"));
    case "run-javascript":
      return resolve(msg("Run JavaScript"));
    case "task-stop":
      return resolve(msg("Stopped a background task"));
    case "task-check":
      return resolve(msg("Checked a background task"));
    case "task-list":
      return resolve(msg("Listed background tasks"));
    case "task-manage":
      return resolve(msg("Managed a background task"));
    case "timer":
      return title.minutes === undefined
        ? resolve(msg("Set a timer"))
        : resolve(msg`Set a timer for ${{ minutes: title.minutes }} min`);
    case "steps-update":
      return resolve(msg("Updated to-dos"));
    case "question":
      return resolve(msg("Asked a question"));
    case "skill":
      return resolve(msg`Skill: ${{ name: title.name }}`);
  }
}

/** @public */
export function formatSearchToolLabel(
  data: Record<string, unknown> | undefined,
  resolve: M = mFallback,
): string | undefined {
  const { query, glob, target } = searchToolLabelParts(data);
  const scope = target ?? glob;
  if (query && scope) return resolve(msg`Searched ${{ query }} in ${{ target: scope }}`);
  if (glob && target) return resolve(msg`Searched files ${{ glob }} in ${{ target }}`);
  if (glob) return resolve(msg`Searched files ${{ glob }}`);
  if (query) return resolve(msg`Searched ${{ query }}`);
  if (target) return resolve(msg`Searched in ${{ target }}`);
  return undefined;
}

/** "Viewed shot.png", "Watching clip.mp4", "Listened to a sound clip".
 * @public */
export function formatMediaToolLabel(
  media: ToolMedia,
  running: boolean,
  resolve: M = mFallback,
): string {
  const name = media.path ? fileDisplayName(media.path) : undefined;
  switch (media.kind) {
    case "image":
      if (name === undefined)
        return running ? resolve(msg("Viewing an image")) : resolve(msg("Viewed an image"));
      return running ? resolve(msg`Viewing ${{ name }}`) : resolve(msg`Viewed ${{ name }}`);
    case "video":
      if (name === undefined)
        return running ? resolve(msg("Watching a video")) : resolve(msg("Watched a video"));
      return running ? resolve(msg`Watching ${{ name }}`) : resolve(msg`Watched ${{ name }}`);
    case "audio":
      if (name === undefined)
        return running
          ? resolve(msg("Listening to a sound clip"))
          : resolve(msg("Listened to a sound clip"));
      return running
        ? resolve(msg`Listening to ${{ name }}`)
        : resolve(msg`Listened to ${{ name }}`);
  }
}

/** @public */
export function formatReadToolLabel(path: string, extraCount = 0, resolve: M = mFallback): string {
  const trimmed = path.trim();
  if (!trimmed) {
    return extraCount > 0
      ? resolve(msg`Read file +${{ count: extraCount }} more`)
      : resolve(msg("Read file"));
  }
  return extraCount > 0
    ? resolve(msg`Read ${{ path: trimmed }} +${{ count: extraCount }} more`)
    : resolve(msg`Read ${{ path: trimmed }}`);
}
