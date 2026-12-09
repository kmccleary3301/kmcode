import {
  collectComposerContextReferences,
  isAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { restoreTrailingTokenSpace } from "@t3tools/shared/composerInlineTokens";
import { collectComposerPromptInlineTokens } from "../../composer-editor-mentions";
import { PLAN_IMPLEMENTATION_PROMPT_PREFIX } from "../../proposedPlan";

/**
 * Terminal-style prompt recall for the composer. ArrowUp on an empty
 * composer walks back through the active thread's sent prompts, ArrowDown
 * walks forward and restores the unsent draft past the newest entry.
 *
 * History is per thread and text only. It is derived from the thread's user
 * messages on every keypress, so there is no store to persist or sync.
 */

const CLAUDE_ULTRATHINK_PREFIX = "Ultrathink:\n";
const REVIEW_COMMENT_BLOCK_PATTERN = /<review_comment\b[^>]*>[\s\S]*?<\/review_comment>/g;
const TRAILING_LEGACY_CONTEXT =
  /\n*<(terminal_context|element_context|preview_annotation)>\n([\s\S]*?)\n<\/\1>\s*$/;

export interface ComposerPromptHistoryMessage {
  readonly id: string;
  readonly role: string;
  readonly text: string;
}

export interface ComposerPromptHistoryEntry {
  readonly id: string;
  readonly prompt: string;
}

export interface ComposerPromptHistory {
  readonly entries: ReadonlyArray<ComposerPromptHistoryEntry>;
  readonly earlier: {
    readonly cursor: string;
    readonly load: () => Promise<void>;
  } | null;
}

/**
 * Active recall. `entryId` is resolved against the current entries on every
 * step, so a server ack replacing an optimistic message or an older page
 * loading cannot move the position. `recalled` is the text put in the
 * composer; once the composer no longer matches it, the user has edited or
 * sent and browsing is over.
 */
export interface ComposerPromptHistoryPosition {
  readonly entryId: string;
  readonly recalled: string;
}

/**
 * Prefer the id. A consecutive duplicate collapse can retire the recalled
 * id while the same text lives on under a newer one, so fall back to the
 * newest entry with matching text.
 */
function findActive(
  entries: ReadonlyArray<ComposerPromptHistoryEntry>,
  position: ComposerPromptHistoryPosition,
): number {
  const byId = entries.findIndex((entry) => entry.id === position.entryId);
  if (byId >= 0) return byId;
  return entries.findLastIndex((entry) => entry.prompt === position.recalled);
}

export interface ComposerPromptHistoryStep {
  readonly position: ComposerPromptHistoryPosition | null;
  readonly prompt: string;
}

/**
 * Drop only the review comments appended at send time, which sit at the
 * end. Cuts the original string at the start of the trailing run of blocks
 * so any review comment block the user typed earlier stays byte-for-byte.
 */
function stripTrailingReviewComments(prompt: string): string {
  let cut = prompt.length;
  for (const match of [...prompt.matchAll(REVIEW_COMMENT_BLOCK_PATTERN)].toReversed()) {
    const blockEnd = match.index + match[0].length;
    if (prompt.slice(blockEnd, cut).trim().length > 0) break;
    cut = match.index;
  }
  return cut === prompt.length ? prompt : prompt.slice(0, cut).trimEnd();
}

/**
 * Inline terminal chips are sent as `@terminal-1:12-13` labels in the text
 * with their content in the trailing block. Once the block is stripped the
 * label points at nothing, so remove it too. Each block entry removes one
 * label (the first match) and the single space beside it. Nothing else in
 * the prompt is touched, so indented code and typed labels survive. Block
 * headers look like `Terminal 1 lines 12-13`.
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripInlineTerminalLabels(prompt: string, headers: ReadonlyArray<string>): string {
  let result = prompt;
  for (const header of headers) {
    const match = /^(.+?) lines? (\d+(?:-\d+)?)$/.exec(header);
    if (!match) continue;
    const label = `@${match[1]!.trim().toLowerCase().replace(/\s+/g, "-")}:${match[2]}`;
    // Whole label only: `@terminal-1:4` must not match inside `@terminal-1:40`
    // or `@terminal-1:4-12`.
    const labelPattern = new RegExp(`(?<![\\w@.-])${escapeRegExp(label)}(?![\\d-])`);
    const index = result.search(labelPattern);
    if (index < 0) continue;
    let end = index + label.length;
    let start = index;
    if (result[end] === " ") end += 1;
    else if (result[start - 1] === " ") start -= 1;
    result = result.slice(0, start) + result.slice(end);
  }
  return result;
}

/**
 * Reduce a sent message to the text the user typed. Send-time appends
 * (terminal and element context blocks, preview annotations, review
 * comments, the Claude ultrathink prefix) are stripped so a recalled prompt
 * never carries stale context from another turn.
 */
export function recallableComposerPrompt(messageText: string): string {
  let prompt = messageText.trim();
  if (prompt.startsWith(CLAUDE_ULTRATHINK_PREFIX)) {
    prompt = prompt.slice(CLAUDE_ULTRATHINK_PREFIX.length);
  }

  while (prompt.length > 0) {
    const withoutReviewComments = stripTrailingReviewComments(prompt);
    if (withoutReviewComments !== prompt) {
      prompt = withoutReviewComments;
      continue;
    }
    const legacy = TRAILING_LEGACY_CONTEXT.exec(prompt);
    if (legacy) {
      if (
        legacy[1] === "preview_annotation" &&
        /^<preview_annotation>\s*$/m.test(legacy[2]!) &&
        !/^(?:Id|Page|Comment|Targets): /m.test(legacy[2]!)
      )
        break;
      const headers = Array.from(legacy[2]!.matchAll(/^- (.+):$/gm), (match) => match[1]!);
      if (legacy[1] !== "preview_annotation" && headers.length === 0) break;
      prompt = prompt.slice(0, legacy.index).trimEnd();
      if (legacy[1] === "terminal_context") prompt = stripInlineTerminalLabels(prompt, headers);
      continue;
    }
    break;
  }

  // Recall is text-only: never create dangling chips without their backing records.
  for (const reference of collectComposerContextReferences(prompt).toReversed()) {
    let { start, end } = reference;
    if (prompt[end] === " ") end += 1;
    else if (prompt[start - 1] === " ") start -= 1;
    prompt = prompt.slice(0, start) + prompt.slice(end);
  }

  // App-composed sends are not text the user typed, so they are not history.
  const trimmed = prompt.trim();
  if (
    isAttachmentOnlyBootstrapPrompt(trimmed) ||
    trimmed.startsWith(PLAN_IMPLEMENTATION_PROMPT_PREFIX)
  ) {
    return "";
  }
  return restoreTrailingTokenSpace(trimmed, collectComposerPromptInlineTokens);
}

/**
 * Oldest first. Consecutive identical prompts collapse into the newest one,
 * matching shell `HISTCONTROL=ignoredups`. Image-only sends have no text and
 * are skipped.
 */
export function buildComposerPromptHistoryEntries(
  messages: ReadonlyArray<ComposerPromptHistoryMessage>,
): ComposerPromptHistoryEntry[] {
  const entries: ComposerPromptHistoryEntry[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    const prompt = recallableComposerPrompt(message.text);
    if (prompt.length === 0) continue;
    const previous = entries[entries.length - 1];
    if (previous && previous.prompt === prompt) {
      entries[entries.length - 1] = { id: message.id, prompt };
      continue;
    }
    entries.push({ id: message.id, prompt });
  }
  return entries;
}

/**
 * Returns null when the key should fall through to normal caret movement.
 * Backward starts only from an empty composer and stops at the oldest entry.
 * Forward past the newest entry empties the composer and ends browsing. An
 * edited or sent recall no longer matches `recalled`, so browsing restarts
 * from scratch on the next backward step.
 */
export function stepComposerPromptHistory(input: {
  readonly direction: "backward" | "forward";
  readonly entries: ReadonlyArray<ComposerPromptHistoryEntry>;
  readonly position: ComposerPromptHistoryPosition | null;
  readonly currentPrompt: string;
}): ComposerPromptHistoryStep | null {
  const { entries, position, currentPrompt } = input;
  const activeIndex =
    position && position.recalled === currentPrompt ? findActive(entries, position) : -1;

  if (input.direction === "backward") {
    if (activeIndex < 0 && currentPrompt.length > 0) return null;
    const entry = entries[activeIndex < 0 ? entries.length - 1 : activeIndex - 1];
    if (!entry) return null;
    return { position: { entryId: entry.id, recalled: entry.prompt }, prompt: entry.prompt };
  }

  if (activeIndex < 0) return null;
  const entry = entries[activeIndex + 1];
  if (!entry) return { position: null, prompt: "" };
  return { position: { entryId: entry.id, recalled: entry.prompt }, prompt: entry.prompt };
}

export interface ComposerPromptHistoryTargetPosition {
  readonly targetKey: string;
  readonly position: ComposerPromptHistoryPosition;
}

/**
 * Handles ArrowUp / ArrowDown prompt history recall across paginated thread
 * history. When ArrowUp reaches the oldest loaded prompt and earlier history
 * exists, loads at most one earlier page per keypress and recalls once that
 * page arrives — provided the user is still focused on the same composer
 * target with an unchanged draft.
 */
export function navigateComposerPromptHistory(input: {
  readonly direction: "backward" | "forward";
  readonly event: Pick<
    KeyboardEvent,
    "shiftKey" | "altKey" | "metaKey" | "ctrlKey" | "isComposing" | "target"
  >;
  readonly targetKey: string;
  readonly canRecallPromptHistory: (targetKey: string, edge: "start" | "end") => boolean;
  readonly readPromptHistory: () => ComposerPromptHistory;
  readonly promptRef: { readonly current: string };
  readonly promptHistoryPositionRef: { current: ComposerPromptHistoryTargetPosition | null };
  readonly pendingPromptHistoryRef: { current: { readonly targetKey: string } | null };
  readonly replacePromptFromHistory: (prompt: string) => void;
}): boolean {
  const {
    direction,
    event,
    targetKey,
    canRecallPromptHistory,
    readPromptHistory,
    promptRef,
    promptHistoryPositionRef,
    pendingPromptHistoryRef,
    replacePromptFromHistory,
  } = input;

  if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) {
    return false;
  }
  const edge = direction === "backward" ? "start" : "end";
  if (!canRecallPromptHistory(targetKey, edge)) return false;
  const currentPrompt = promptRef.current;
  const recalled = promptHistoryPositionRef.current;
  const position =
    recalled?.targetKey === targetKey && recalled.position.recalled === currentPrompt
      ? recalled.position
      : null;
  if (position === null && currentPrompt.length > 0) return false;

  if (direction === "forward") {
    pendingPromptHistoryRef.current = null;
  } else if (pendingPromptHistoryRef.current?.targetKey === targetKey) {
    return true;
  }

  const recallStep = (history: ComposerPromptHistory) => {
    const step = stepComposerPromptHistory({
      direction,
      entries: history.entries,
      position,
      currentPrompt,
    });
    if (!step) return false;
    promptHistoryPositionRef.current = step.position
      ? { targetKey, position: step.position }
      : null;
    replacePromptFromHistory(step.prompt);
    return true;
  };

  const history = readPromptHistory();
  if (recallStep(history)) return true;
  if (direction === "forward" || history.earlier === null) return false;

  const target = event.target;
  const request = { targetKey };
  pendingPromptHistoryRef.current = request;
  const earlier = history.earlier;
  void (async () => {
    // One page per press: a page with no typed prompt leaves the next press to load the one before it.
    await earlier.load();
    if (
      pendingPromptHistoryRef.current === request &&
      promptHistoryPositionRef.current === recalled &&
      promptRef.current === currentPrompt &&
      target instanceof HTMLElement &&
      target.ownerDocument.activeElement === target &&
      canRecallPromptHistory(targetKey, edge)
    ) {
      recallStep(readPromptHistory());
    }
    if (pendingPromptHistoryRef.current === request) pendingPromptHistoryRef.current = null;
  })();
  return true;
}
