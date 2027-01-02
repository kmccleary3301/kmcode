import {
  isOrchestrationV2WorkActive,
  isToolLifecycleItemType,
  type AssetResource,
  type RuntimeItemStatus,
  type ToolActivitySource,
  type ToolActivitySurface,
  type ToolActivityIcon,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import {
  resolveT3McpSummaryAction,
  resolveT3McpToolDefinition,
  type T3McpToolDefinition,
  type T3McpToolSummaryAction,
} from "@t3tools/shared/t3McpToolPresentation";
import { classifyMarkdownImageSource } from "@t3tools/client-runtime/markdown-images";
import { resolveMediaSource } from "@t3tools/client-runtime/media-source";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { markdownDestinationHostPath } from "@t3tools/shared/markdownLinks";
import { viewedImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { fileBasename, fileDisplayName } from "@t3tools/shared/path";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { parseToolDeviceArguments, parseToolDeviceName } from "@t3tools/shared/toolDevice";
import {
  classifyToolActivity,
  collectToolFilePaths,
  formatSearchToolLabel,
} from "@t3tools/shared/toolActivity";
import { formatMediaToolLabel } from "@t3tools/shared/toolActivityCopy";
import { toolMedia, type ToolMedia, type ToolMediaKind } from "@t3tools/shared/toolMedia";
import { toolOutputIndicatesFailure } from "@t3tools/shared/toolOutput";

import {
  summarizeT3ToolCalls,
  t3ToolOutcomeLabel,
  t3ToolResultIndicatesFailure,
  type T3ToolSummaryCall,
} from "@t3tools/client-runtime/t3ToolSummary";
import { mFallback, msg, plural, part, type Msg } from "gt-i18n";
import { commandHeadline } from "./commandLabel.ts";
import { t3ToolSentence } from "./t3ToolSentences.ts";
import type { M } from "gt-i18n";

export interface DiffStats {
  readonly added: number;
  readonly removed: number;
}

/** `+n −m` with zero sides omitted; empty when nothing changed. */
export function formatDiffStats(stats: DiffStats): string {
  return [stats.added > 0 ? `+${stats.added}` : "", stats.removed > 0 ? `−${stats.removed}` : ""]
    .filter(Boolean)
    .join(" ");
}

/** Line counts of a successful edit; the wire carries counts, not patch bodies. */
export function turnItemDiffStats(item: OrchestrationV2TurnItem | undefined): DiffStats | null {
  if (
    item?.type !== "file_change" ||
    item.status === "failed" ||
    parseToolDeviceName(item.fileName) !== undefined
  ) {
    return null;
  }
  if (item.additions === undefined && item.deletions === undefined) return null;
  return { added: item.additions ?? 0, removed: item.deletions ?? 0 };
}

export type WorkLogToolLifecycleStatus = RuntimeItemStatus | "stopped" | "idle";

export function toolItemForDisplay(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  switch (item.type) {
    case "command_execution":
    case "dynamic_tool": {
      const { output: _output, ...displayItem } = item;
      return displayItem;
    }
    case "file_change": {
      const { diffStr, oldStr: _oldStr, newStr: _newStr, ...displayItem } = item;
      // A failed edit's diffStr holds the provider's error, not a diff.
      return item.status === "failed" && diffStr?.trim()
        ? { ...displayItem, diffStr }
        : displayItem;
    }
    default:
      return item;
  }
}

type CompactionLabelItem = Pick<
  Extract<OrchestrationV2TurnItem, { type: "compaction" }>,
  "status" | "beforeTokenCount" | "afterTokenCount"
>;

export function contextCompactionTokenCounts(
  item: CompactionLabelItem,
): { readonly before: string; readonly after: string } | null {
  if (
    item.status === "running" ||
    item.beforeTokenCount === undefined ||
    item.afterTokenCount === undefined
  ) {
    return null;
  }
  return { before: formatTokens(item.beforeTokenCount), after: formatTokens(item.afterTokenCount) };
}

export function contextCompactionLabel(item: CompactionLabelItem, resolve: M = mFallback): string {
  if (item.status === "failed") return resolve(msg("Context compaction failed"));
  if (item.status === "cancelled" || item.status === "interrupted")
    return resolve(msg("Context compaction stopped"));
  if (isOrchestrationV2WorkActive(item.status)) return resolve(msg("Compacting context"));
  const tokens = contextCompactionTokenCounts(item);
  return tokens
    ? resolve(
        msg`Context compacted ${{ before: tokens.before }} → ${{ after: tokens.after }} tokens`,
      )
    : resolve(msg("Context compacted"));
}

export interface WorkLogPresentationEntry {
  readonly questionAnswer?: import("@t3tools/contracts").UserInputAttachmentAnswerPayload;
  readonly id: string;
  readonly createdAt: string;
  readonly label: string;
  readonly tone: "thinking" | "tool" | "info" | "error";
  readonly command?: string;
  readonly rawCommand?: string;
  readonly detail?: string;
  readonly viewedImagePath?: string;
  readonly changedFiles?: ReadonlyArray<string>;
  readonly toolTitle?: string;
  readonly toolData?: unknown;
  readonly requestKind?: string;
  readonly itemType?: OrchestrationV2TurnItem["type"];
  readonly toolLifecycleStatus?: WorkLogToolLifecycleStatus;
  readonly structuredPayload?: OrchestrationV2TurnItem;
  readonly toolSource?: ToolActivitySource;
  readonly toolSurface?: ToolActivitySurface;
  readonly toolIcon?: ToolActivityIcon;
}

export type ToolGroupAction =
  | "link-pr"
  | "unlink-pr"
  | "list-prs"
  | "watch-pr"
  | "unwatch-pr"
  | "read"
  | "edit"
  | "command"
  | "thread-create"
  | "browser"
  | "device"
  | "file-search"
  | "code-search"
  | "search"
  | "other"
  | "update";

export type ToolGroupSummaryKind =
  | "pull-request"
  | ToolGroupAction
  | ToolMediaKind
  | "dynamic-tool"
  | "reasoning"
  | "agent-tool"
  | "tone-tool"
  | "mixed";

export function normalizeCompactToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

/** Active and settled verb per tool; the tense is the step's status. */
const TOOL_VERBS: Record<string, readonly [active: string | Msg, settled: string | Msg]> = {
  read: [msg("Reading"), msg({ context: "tool verb, past tense" })`Read`],
  edit: [msg("Editing"), msg("Edited")],
  ast_edit: [msg("Editing"), msg("Edited")],
  write: [msg("Writing"), msg("Wrote")],
  grep: [msg("Searching"), msg("Searched")],
  rg: [msg("Searching"), msg("Searched")],
  ast_grep: [msg("Searching"), msg("Searched")],
  search: [msg("Searching"), msg("Searched")],
  web_search: [msg("Searching the web for"), msg("Searched the web for")],
  find: [msg("Looking for"), msg("Looked for")],
  glob: [msg("Looking for"), msg("Looked for")],
  ls: [msg("Listing"), msg("Listed")],
  list: [msg("Listing"), msg("Listed")],
  bash: [msg("Running"), msg("Ran")],
  shell: [msg("Running"), msg("Ran")],
  eval: [msg("Running"), msg("Ran")],
  todo: [msg("Updating plan"), msg("Updated plan")],
  hub: [msg("Waiting for"), msg("Waited for")],
  wait: [msg("Waiting for"), msg("Waited for")],
  task: [msg("Delegating"), msg("Delegated")],
  browser: [msg("Browsing"), msg("Browsed")],
  fetch: [msg("Fetching"), msg("Fetched")],
  view_image: [msg("Viewing"), msg("Viewed")],
};

const MEDIA_VERBS: Record<ToolMediaKind, readonly [active: string | Msg, settled: string | Msg]> = {
  image: TOOL_VERBS.view_image!,
  video: [msg("Watching"), msg("Watched")],
  audio: [msg("Listening to"), msg("Listened to")],
};

const MEDIA_NOUNS: Record<ToolMediaKind, string | Msg> = {
  image: msg("an image"),
  video: msg("a video"),
  audio: msg("a sound clip"),
};

const TODO_VERBS: Record<string, readonly [active: string | Msg, settled: string | Msg]> = {
  init: [msg("Planning"), msg("Planned")],
  append: [msg("Adding to plan"), msg("Added to plan")],
  start: [msg("Starting"), msg("Started")],
  done: [msg("Checking off"), msg("Checked off")],
  rm: [msg("Dropping"), msg("Dropped")],
  drop: [msg("Dropping"), msg("Dropped")],
  view: TOOL_VERBS.read!,
};

const CODE_LANGUAGE_NAMES: Record<string, string> = {
  py: "Python",
  python: "Python",
  js: "JavaScript",
  javascript: "JavaScript",
  ts: "TypeScript",
  typescript: "TypeScript",
};

/** Files a patch names itself, for edit tools whose arguments carry no path of their own. */
const PATCHED_FILE = /^(?:@@:open|\*\*\* (?:Add|Update|Delete) File:) (.+)$/gmu;

/** Arguments of T3's own tools that add to a sentence which already says what happened. */
const T3_TOOL_OBJECT_KEYS = ["query", "title", "name", "message"] as const;

function firstOfMany(values: ReadonlyArray<string>): string {
  const [first = "", ...rest] = values;
  return rest.length > 0 ? `${first} +${rest.length}` : first;
}

function stringList(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter(
    (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
  );
}

/** Verb for a tool in the tense its status implies; unknown tools read "Running x" or "Ran x". */
export function toolVerb(toolName: string, running: boolean, resolve: M = mFallback): string {
  const name = toolName.trim().toLowerCase();
  const verbs = Object.hasOwn(TOOL_VERBS, name) ? TOOL_VERBS[name] : undefined;
  if (verbs !== undefined) return resolve(running ? verbs[0] : verbs[1]);
  const title = toolName.trim().replace(/^run\s+(?=\S)/iu, "");
  return running ? resolve(msg`Running ${{ name: title }}`) : resolve(msg`Ran ${{ name: title }}`);
}

export interface ToolVerbObject {
  readonly verb: string;
  readonly object: string;
  /** The object is a file path: render basename bold, folder muted. */
  readonly objectIsPath: boolean;
  /** The step showed or played this kind of file to the model; its name alone identifies it. */
  readonly media?: ToolMediaKind | undefined;
  /** Where a command ran, when its script changed folder first. */
  readonly folder?: string | undefined;
  /** The agent's own description of the step (`i`, `_i`, `description`). */
  readonly intent: string | undefined;
  /** A search that settled without results: informative, not a failure. */
  readonly noMatch: boolean;
}

interface SearchResultEvidence {
  readonly output?: unknown;
  readonly outputOmitted?: boolean | undefined;
  readonly details?: unknown;
}

function searchFoundNothing(result: SearchResultEvidence): boolean {
  const details = asRecord(result.details);
  if (typeof details?.matchCount === "number") return details.matchCount === 0;
  if (typeof details?.fileCount === "number") return details.fileCount === 0;
  if (typeof result.output === "string") {
    const output = result.output.trim();
    return (
      output.length === 0 ||
      /^(?:no (?:matches|files|results)(?: found)?|0 matches)\b/i.test(output)
    );
  }
  return result.output === undefined && result.outputOmitted !== true;
}

function localizedCount(count: number, noun: "phase" | "job" | "step", resolve: M): string {
  switch (noun) {
    case "phase":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} phase`,
            other: part`${{ count }} phases`,
          },
        )}`,
      );
    case "job":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} job`,
            other: part`${{ count }} jobs`,
          },
        )}`,
      );
    case "step":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} step`,
            other: part`${{ count }} steps`,
          },
        )}`,
      );
  }
}

export function deriveToolVerbObject(
  input: {
    readonly toolName: string;
    readonly args: unknown;
    readonly running: boolean;
    /** The settled result as the client sees it; decides "No matches" for searches. */
    readonly result?: SearchResultEvidence | undefined;
    /** A curated name ("Read a T3 thread") that reads better than "Ran mcp__…" for unknown tools. */
    readonly displayName?: string | undefined;
    /** Shortens a folder a search ran in; paths a client renders itself stay as they came. */
    readonly formatPath?: ((path: string) => string) | undefined;
  },
  resolve: M = mFallback,
): ToolVerbObject {
  const name = input.toolName.trim().toLowerCase();
  const args = asRecord(input.args) ?? {};
  const text = (key: string) => {
    const value = args[key];
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
  };
  const intent = text("i") ?? text("_i") ?? text("description");
  const deviceTool = name === "read" ? parseToolDeviceName(text("path") ?? "") : undefined;
  if (deviceTool !== undefined) {
    const displayName = resolveT3McpToolDefinition(deviceTool)?.displayName ?? deviceTool;
    return {
      verb: input.running ? resolve(msg("Checking usage for")) : resolve(msg("Checked usage for")),
      object: displayName,
      objectIsPath: false,
      intent: undefined,
      noMatch: false,
    };
  }
  const media = toolMedia(input.toolName, input.args);
  if (media !== undefined) {
    return {
      verb: resolve(MEDIA_VERBS[media.kind][input.running ? 0 : 1]),
      object: media.path ?? resolve(MEDIA_NOUNS[media.kind]),
      objectIsPath: media.path !== undefined,
      media: media.kind,
      intent,
      noMatch: false,
    };
  }
  let object: string;
  let objectIsPath = false;
  let folder: string | undefined;
  let noMatch = false;
  let verbs: readonly [active: string | Msg, settled: string | Msg] | undefined;
  switch (name) {
    case "read":
    case "edit":
    case "ast_edit":
    case "write":
    case "view_image": {
      const path =
        text("path") ??
        text("file_path") ??
        (firstOfMany(
          Array.from((text("input") ?? text("patch") ?? "").matchAll(PATCHED_FILE), (match) =>
            match[1]!.trim(),
          ),
        ) ||
          undefined);
      object = path ?? resolve(msg("file"));
      objectIsPath = path !== undefined;
      break;
    }
    case "grep":
    case "rg":
    case "ast_grep":
    case "search":
    case "find":
    case "glob": {
      const pattern = text("pattern") ?? text("query") ?? "";
      const scope = text("path")
        ?.split(";")
        .map((path) => input.formatPath?.(path.trim()) ?? path.trim())
        .join(", ");
      object =
        scope && pattern ? `${pattern} in ${scope}` : pattern || scope || resolve(msg("files"));
      noMatch = !input.running && input.result !== undefined && searchFoundNothing(input.result);
      break;
    }
    case "ls":
    case "list":
      object = text("path") ?? ".";
      break;
    case "bash":
    case "shell": {
      const headline = commandHeadline(text("command") ?? "");
      object = headline.text || resolve(msg("command"));
      folder = headline.folder;
      break;
    }
    case "eval": {
      const code = text("language") ?? text("lang");
      const language = code
        ? (CODE_LANGUAGE_NAMES[code.toLowerCase()] ?? code)
        : resolve(msg("code"));
      const headline = text("title") ?? text("code")?.split("\n", 1)[0]?.trim();
      object = headline ? `${language} · ${headline}` : language;
      break;
    }
    case "todo": {
      const op = text("op");
      const phases = Array.isArray(args.phases) ? args.phases : [];
      if (op === undefined || !Object.hasOwn(TODO_VERBS, op)) {
        object =
          phases.length > 0
            ? localizedCount(phases.length, "phase", resolve)
            : (op ?? resolve(msg("plan")));
        break;
      }
      verbs = TODO_VERBS[op];
      if (op === "init") {
        const lists = Array.isArray(args.list) ? args.list : [args];
        const steps = lists.reduce(
          (count: number, list) => count + stringList(asRecord(list)?.items).length,
          0,
        );
        object = steps > 0 ? localizedCount(steps, "step", resolve) : resolve(msg("the work"));
        break;
      }
      object =
        firstOfMany(stringList(op === "append" ? args.items : args.task)) ||
        text("phase") ||
        resolve(msg("plan"));
      break;
    }
    case "hub":
    case "wait": {
      const ids = Array.isArray(args.ids) ? args.ids.length : 0;
      object = ids > 0 ? localizedCount(ids, "job", resolve) : resolve(msg("background jobs"));
      break;
    }
    case "task": {
      const tasks = Array.isArray(args.tasks) ? args.tasks : [];
      const first = asRecord(tasks.at(0));
      const label =
        (typeof first?.name === "string" && first.name) ||
        (typeof first?.task === "string" && first.task.split("\n")[0]) ||
        text("task") ||
        text("agent") ||
        resolve(msg("task"));
      object = tasks.length > 1 ? `${label} +${tasks.length - 1}` : label;
      // A named agent is who gets the work; the tracker that takes this row's place says the same.
      if (typeof first?.name === "string" && first.name)
        verbs = [msg("Delegating to"), msg("Delegated to")];
      break;
    }
    case "web_search":
      object = text("query") ?? resolve(msg("the web"));
      break;
    default: {
      if (input.displayName && resolveT3McpToolDefinition(input.toolName)) {
        const key = T3_TOOL_OBJECT_KEYS.find((candidate) => text(candidate) !== undefined);
        object = key ? text(key)!.split("\n")[0]!.trim() : "";
        break;
      }
      // Markup is a document the tool was given, not its subject.
      const firstValue = Object.entries(args).find(
        ([key, value]) =>
          key !== "i" &&
          key !== "_i" &&
          key !== "description" &&
          typeof value === "string" &&
          !value.trimStart().startsWith("<"),
      )?.[1];
      object = typeof firstValue === "string" ? (firstValue.split("\n")[0]?.trim() ?? "") : "";
    }
  }
  const knownTool = Object.hasOwn(TOOL_VERBS, name);
  return {
    verb: verbs
      ? resolve(input.running ? verbs[0] : verbs[1])
      : !knownTool && input.displayName?.trim()
        ? input.displayName.trim()
        : toolVerb(input.toolName, input.running, resolve),
    object,
    objectIsPath,
    folder,
    intent:
      intent !== undefined && intent.toLowerCase() === object.toLowerCase() ? undefined : intent,
    noMatch,
  };
}

/** What a search looked for. */
function searchedPattern(entry: WorkLogPresentationEntry): string | undefined {
  if (toolGroupAction(entry) !== "code-search") return undefined;
  const item = entry.structuredPayload;
  const args = asRecord(workEntryToolInput(entry) ?? entry.toolData);
  const pattern = item?.type === "file_search" ? item.pattern : (args?.pattern ?? args?.query);
  return typeof pattern === "string" ? pattern.trim() || undefined : undefined;
}

/** A longer pattern would push the rest of a summary out of its line. */
const SUMMARY_PATTERN_LENGTH = 40;

/** `└ a.ts, b.ts, +4`: files by basename, searches by pattern. */
export function explorationSubline(entries: ReadonlyArray<WorkLogPresentationEntry>): string {
  const seen = new Set<string>();
  const targets: string[] = [];
  for (const entry of entries) {
    const item = entry.structuredPayload;
    const args = asRecord(item?.type === "dynamic_tool" ? item.input : entry.toolData) ?? {};
    const path = entry.changedFiles?.[0] ?? (typeof args.path === "string" ? args.path : undefined);
    const target =
      searchedPattern(entry) ??
      path
        ?.trim()
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop();
    if (!target || seen.has(target)) continue;
    seen.add(target);
    targets.push(target);
  }
  if (targets.length === 0) return "";
  const shown = targets.slice(0, 3).join(", ");
  return targets.length > 3 ? `└ ${shown}, +${targets.length - 3}` : `└ ${shown}`;
}

/**
 * Which consecutive steps merge into one row: exploration, edits, or other
 * generic tools ("Used 3 tools"). Commands, eval, web search, plan updates and
 * task delegation always stand alone.
 */
export type ToolCoalesceCategory = "explore" | "edit" | "other" | "individual";

const STANDALONE_DYNAMIC_TOOLS = new Set(["eval", "task", "todo", "web_search"]);

const EXPLORE_ACTIONS = new Set<ToolGroupAction>(["read", "code-search", "file-search"]);

export function workEntryCoalesceCategory(entry: WorkLogPresentationEntry): ToolCoalesceCategory {
  if (entry.itemType === "reasoning") return "individual";
  if (workEntryMedia(entry) !== undefined) return "explore";
  const action = toolGroupAction(entry);
  if (EXPLORE_ACTIONS.has(action)) return "explore";
  if (action === "edit" && entry.itemType === "file_change") return "edit";
  if (action === "command" || action === "search") return "individual";
  const payload = entry.structuredPayload;
  if (
    payload?.type === "dynamic_tool" &&
    STANDALONE_DYNAMIC_TOOLS.has((payload.toolName ?? "").trim().toLowerCase())
  ) {
    return "individual";
  }
  return "other";
}

/** Who a delegation names, in the order it starts them. */
export function delegatedAgentNames(entry: WorkLogPresentationEntry): ReadonlyArray<string> {
  const tasks = asRecord(workEntryToolInput(entry))?.tasks;
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((task) => {
    const name = asRecord(task)?.name;
    return typeof name === "string" && name ? [name] : [];
  });
}

/** `Worked for 39s · 14 steps · edited 3 files +120 −8` */
export function formatTurnFoldSummary(
  input: {
    readonly duration: string | null;
    readonly stepCount: number;
    readonly filesEdited: number;
    readonly diffStats: DiffStats;
  },
  resolve: M = mFallback,
): string {
  const parts = [
    input.duration
      ? resolve(msg`Worked for ${{ duration: input.duration }}`)
      : resolve(msg("Worked")),
  ];
  if (input.stepCount > 0) {
    parts.push(localizedCount(input.stepCount, "step", resolve));
  }
  if (input.filesEdited > 0) {
    const stats = formatDiffStats(input.diffStats);
    parts.push(
      resolve(
        msg`${plural(
          { count: input.filesEdited },
          {
            one: part`edited ${{ count: input.filesEdited }} file`,
            other: part`edited ${{ count: input.filesEdited }} files`,
          },
        )}${stats ? ` ${stats}` : ""}`,
      ),
    );
  }
  return parts.join(" · ");
}

function workEntryToolName(
  entry: Pick<WorkLogPresentationEntry, "label" | "toolTitle" | "toolData" | "structuredPayload">,
): string | undefined {
  const item = entry.structuredPayload;
  if (item?.type === "dynamic_tool" && item.toolName) return item.toolName;
  const data = asRecord(entry.toolData);
  if (typeof data?.server === "string" && typeof data.tool === "string") {
    return `${data.server}.${data.tool}`;
  }
  if (typeof data?.toolName === "string") return data.toolName;
  return resolveT3McpToolDefinition(entry.toolTitle) ? entry.toolTitle : entry.label;
}

function workEntryToolInput(
  entry: Pick<WorkLogPresentationEntry, "toolData" | "structuredPayload">,
): unknown {
  const item = entry.structuredPayload;
  const data = asRecord(entry.toolData);
  return item?.type === "dynamic_tool"
    ? item.input
    : (data?.arguments ?? data?.input ?? data?.rawInput);
}

/** The image, video or sound this step showed or played to the model. */
export function workEntryMedia(entry: WorkLogPresentationEntry): ToolMedia | undefined {
  const checks = checksFor(entry);
  if (checks.media === undefined) {
    const isToolCall = entry.itemType === "dynamic_tool" || entry.itemType === undefined;
    checks.media = isToolCall
      ? (toolMedia(workEntryToolName(entry), workEntryToolInput(entry)) ?? null)
      : null;
  }
  return checks.media ?? undefined;
}

/** "Viewed shot.png" for a media step, in the tense its status implies. */
export function workEntryMediaLabel(
  entry: WorkLogPresentationEntry,
  resolve: M = mFallback,
): string | undefined {
  const media = workEntryMedia(entry);
  return media && formatMediaToolLabel(media, entry.toolLifecycleStatus === "inProgress", resolve);
}

function workEntryToolOutput(
  entry: Pick<WorkLogPresentationEntry, "toolData" | "structuredPayload">,
): unknown {
  const item = entry.structuredPayload;
  const data = asRecord(entry.toolData);
  return item?.type === "dynamic_tool"
    ? item.output
    : (data?.output ?? data?.result ?? data?.rawOutput ?? data?.content);
}

function t3ToolStatusKey(status: string | undefined) {
  return status === "inProgress" ||
    status === "completed" ||
    status === "failed" ||
    status === "declined" ||
    status === "stopped"
    ? status
    : "other";
}

function resolveT3McpToolPresentation(
  definition: T3McpToolDefinition | null,
  status: string | undefined,
  data: unknown,
  resolve: M,
) {
  if (!definition) return null;
  const detail = definition.labels[3];

  const actionKind =
    definition.summaryAction === "link-pr" ||
    definition.summaryAction === "unlink-pr" ||
    definition.summaryAction === "list-prs" ||
    definition.summaryAction === "watch-pr" ||
    definition.summaryAction === "unwatch-pr"
      ? definition.summaryAction
      : undefined;
  const payload = asRecord(data);
  const input =
    asRecord(payload?.arguments) ?? asRecord(payload?.input) ?? asRecord(payload?.rawInput);
  const urlTarget =
    typeof input?.url === "string" ? sourceControlClients.parseChangeRequestUrl(input.url) : null;
  const number = urlTarget?.link.number ?? input?.number;
  const { shortLabel } = (urlTarget?.definition ?? sourceControlClients.get(undefined))
    .changeRequest;
  const pullRequestNumber =
    actionKind !== undefined &&
    actionKind !== "list-prs" &&
    typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number > 0
      ? number
      : null;
  const sentence = t3ToolSentence(definition.labels);
  const statusKey = t3ToolStatusKey(status);
  // A tool added to the shared table after `t3ToolSentences.ts` was generated.
  const [action, running, completed] = definition.labels;
  const fallbackVerb =
    status === "inProgress"
      ? running
      : status === "completed"
        ? completed
        : status === "failed"
          ? `Failed to ${action.toLowerCase()}`
          : status === "declined"
            ? `Declined to ${action.toLowerCase()}`
            : status === "stopped"
              ? `Stopped ${running.toLowerCase()}`
              : running;
  const displayName =
    sentence === undefined
      ? `${fallbackVerb} ${pullRequestNumber === null ? detail : `${shortLabel} #${pullRequestNumber}`}`
      : pullRequestNumber !== null && sentence.changeRequest !== undefined
        ? resolve(
            sentence.changeRequest({
              status: statusKey,
              changeRequest: shortLabel,
              number: String(pullRequestNumber),
            }),
          )
        : resolve(sentence.detail({ status: statusKey }));
  return {
    displayName,
    icon: definition.icon,
    ...(actionKind === undefined ? {} : { action: actionKind }),
  };
}

export function liveActivityToolStatus(status: string | undefined, presentTense: boolean) {
  if (status === "failed" || status === "declined" || status === "stopped" || status === "idle") {
    return status;
  }
  if (presentTense || status === "inProgress") return "inProgress";
  return "completed";
}

export function genericCommandStatusLabel(
  status: ReturnType<typeof liveActivityToolStatus>,
  resolve: M = mFallback,
) {
  return resolve(
    status === "inProgress"
      ? msg("Running command")
      : status === "failed"
        ? msg("Failed command")
        : status === "declined"
          ? msg("Declined command")
          : status === "stopped"
            ? msg("Stopped command")
            : msg("Ran command"),
  );
}

const GENERIC_COMMAND_TITLES = new Set(["Ran command", "Run command", "Command"]);

export function commandlessCommandLabel(
  entry: Pick<
    WorkLogPresentationEntry,
    "itemType" | "command" | "toolTitle" | "label" | "structuredPayload"
  >,
  status: ReturnType<typeof liveActivityToolStatus>,
  resolve: M = mFallback,
): string | null {
  if (entry.itemType !== "command_execution" || entry.command?.trim()) return null;
  // The provider's own title, before a client substitutes its translated fallback.
  const title = (
    entry.structuredPayload ? entry.structuredPayload.title : entry.toolTitle || entry.label
  )?.trim();
  return !title || GENERIC_COMMAND_TITLES.has(normalizeCompactToolLabel(title))
    ? genericCommandStatusLabel(status, resolve)
    : null;
}

export function resolveWorkEntryToolPresentation(
  entry: Pick<
    WorkLogPresentationEntry,
    "label" | "toolTitle" | "toolData" | "toolLifecycleStatus" | "structuredPayload"
  >,
  fallbackStatus?: "inProgress" | "completed",
  resolve: M = mFallback,
) {
  const definition = resolveT3McpToolDefinition(
    workEntryToolName(entry),
    workEntryToolInput(entry),
  );
  const output = workEntryToolOutput(entry);
  const failed = definition !== null && t3ToolResultIndicatesFailure(output);
  const status = entry.toolLifecycleStatus ?? fallbackStatus;
  const presentation = resolveT3McpToolPresentation(
    definition,
    failed ? "failed" : status,
    entry.toolData,
    resolve,
  );
  if (definition === null || presentation === null || failed || status !== "completed") {
    return presentation;
  }
  const outcomeLabel = t3ToolOutcomeLabel(
    definition.summaryAction,
    { input: workEntryToolInput(entry), output, outcome: "completed" },
    resolve,
  );
  return outcomeLabel === undefined ? presentation : { ...presentation, displayName: outcomeLabel };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export type WorkEntryDeviceOperation =
  | { readonly kind: "call"; readonly toolName: string; readonly input: unknown }
  | { readonly kind: "lookup"; readonly toolName: string };

// Some agents call the app's own tools from the shell, plain or in a loop that waits for a result.
const APP_TOOL_COMMAND =
  /^(?:(?:while|until|for)\b[^;]*;\s*do\s+|sleep\s+[\d.]+\w?\s*(?:;|&&)\s*)*(?:\w+=\$\()?(mcp__[\w-]+?__\w+)\b(?:\s+(?:-j|--json)\s+'([^']*)')?/u;

function appToolCommand(command: string): WorkEntryDeviceOperation | null {
  if (!command.includes("mcp__")) return null;
  const [, toolName, json] = APP_TOOL_COMMAND.exec(commandHeadline(command).text) ?? [];
  if (toolName === undefined || resolveT3McpToolDefinition(toolName) === null) return null;
  try {
    return { kind: "call", toolName, input: json === undefined ? {} : JSON.parse(json) };
  } catch {
    // The shell filled part of it in, so only the tool is known.
    return { kind: "call", toolName, input: {} };
  }
}

/** The call or usage lookup represented by an OMP tool-device turn item, or by a shell command. */
export function workEntryDeviceOperation(
  item: OrchestrationV2TurnItem | undefined,
): WorkEntryDeviceOperation | null {
  if (item?.type === "command_execution") return appToolCommand(item.input);
  if (item?.type === "file_change") {
    const toolName = parseToolDeviceName(item.fileName);
    return toolName === undefined
      ? null
      : { kind: "call", toolName, input: parseToolDeviceArguments(item.newStr) };
  }
  if (item?.type !== "dynamic_tool") return null;
  const args = asRecord(item.input);
  const path = typeof args?.path === "string" ? args.path : "";
  const toolName = parseToolDeviceName(path);
  if (toolName === undefined) return null;
  if (item.toolName === "read") return { kind: "lookup", toolName };
  if (item.toolName === "write") {
    return {
      kind: "call",
      toolName,
      input: parseToolDeviceArguments(
        args !== null && typeof args.content === "string" ? args.content : undefined,
      ),
    };
  }
  return null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function commandResultContent(value: unknown): string | null {
  const direct = nonEmptyString(value);
  if (direct) return direct;

  const record = asRecord(value);
  const content = record?.content;
  const contentText = nonEmptyString(content);
  if (contentText) return contentText;
  const blocks = Array.isArray(value) ? value : Array.isArray(content) ? content : null;
  if (blocks === null) return null;

  const chunks = blocks.flatMap((entry) => {
    const text = nonEmptyString(entry) ?? nonEmptyString(asRecord(entry)?.text);
    return text ? [text] : [];
  });
  return chunks.length > 0 ? chunks.join("\n") : null;
}

/** Returns provider command output before it is formatted for a work-log row. */
export function extractCommandOutputText(dataValue: unknown): string | null {
  const data = asRecord(dataValue);
  const item = asRecord(data?.item);
  const itemResult = asRecord(item?.result);
  const rawOutput = asRecord(data?.rawOutput);
  const outputStreams = [
    nonEmptyString(rawOutput?.stdout),
    nonEmptyString(rawOutput?.stderr),
  ].filter((value): value is string => value !== null);
  const acpContent = Array.isArray(data?.content)
    ? data.content
        .flatMap((entryValue) => {
          const entry = asRecord(entryValue);
          const content = asRecord(entry?.content);
          const text = entry?.type === "content" ? nonEmptyString(content?.text) : null;
          return text ? [text] : [];
        })
        .join("\n")
    : null;
  const candidates = [
    item?.aggregatedOutput,
    itemResult?.content,
    data?.rawOutput,
    rawOutput?.content,
    outputStreams.length > 0 ? outputStreams.join("\n") : null,
    rawOutput?.output,
    acpContent,
    data?.result,
  ];
  for (const candidate of candidates) {
    const text = commandResultContent(candidate);
    if (text) return text;
  }
  return null;
}

function textRepeatsCommand(text: string, commands: ReadonlyArray<string | null>): boolean {
  const truncated = text.endsWith("...")
    ? text.slice(0, -3)
    : text.endsWith("\u2026")
      ? text.slice(0, -1)
      : null;
  return commands.some((candidate) => {
    const command = candidate?.trim();
    if (!command) return false;
    if (command === text) return true;
    return (
      truncated !== null &&
      truncated.length > 0 &&
      command.length > truncated.length &&
      command.startsWith(truncated)
    );
  });
}

/** Identifies command text echoed as detail, including ingestion-truncated prefixes. */
export function commandDetailRepeatsCommand(input: {
  readonly detail: string;
  readonly command: string | null;
  readonly rawCommand: string | null;
  readonly toolName: unknown;
  readonly data: unknown;
}): boolean {
  const toolName = nonEmptyString(input.toolName)?.trim();
  const detail = input.detail.trim();
  const commands = [input.command, input.rawCommand];
  if (toolName) {
    const prefix = `${toolName}:`;
    if (detail.toLowerCase().startsWith(prefix.toLowerCase())) {
      const unprefixed = detail.slice(prefix.length).trim();
      if (textRepeatsCommand(unprefixed, commands)) return true;
    }
  }

  if (!textRepeatsCommand(detail, commands)) return false;
  const data = asRecord(input.data);
  const item = asRecord(data?.item);
  const itemInput = asRecord(item?.input);
  const itemResult = asRecord(item?.result);
  const hasStructuredCommand = [
    item?.command,
    itemInput?.command,
    itemResult?.command,
    data?.command,
  ].some((value) =>
    Array.isArray(value)
      ? value.some((part) => nonEmptyString(part) !== null)
      : nonEmptyString(value) !== null,
  );
  return (
    !hasStructuredCommand ||
    item !== null ||
    data?.toolCallId !== undefined ||
    nonEmptyString(data?.kind)?.toLowerCase() === "execute"
  );
}

function workLogEntryIsToolLike(entry: WorkLogPresentationEntry): boolean {
  if (entry.tone === "tool" || entry.tone === "thinking" || entry.tone === "error") return true;
  if (entry.command !== undefined && entry.command.trim().length > 0) return true;
  if (entry.requestKind !== undefined) return true;
  return entry.itemType !== undefined && isToolLifecycleItemType(entry.itemType);
}

function workEntryIndicatesToolFailureFromOutput(
  entry: WorkLogPresentationEntry,
  includeCommand: boolean,
): boolean {
  if (
    entry.tone === "error" ||
    entry.toolLifecycleStatus === "failed" ||
    entry.toolLifecycleStatus === "declined"
  ) {
    return true;
  }
  // Reasoning detail is the model's own prose (often tens of KB), not tool
  // output: scanning it is slow on long threads and misreads phrases like
  // "that exit code 2 is expected" as a failed tool.
  if (!workLogEntryIsToolLike(entry) || entry.itemType === "reasoning") return false;
  if (
    resolveT3McpToolDefinition(workEntryToolName(entry)) &&
    t3ToolResultIndicatesFailure(workEntryToolOutput(entry))
  ) {
    return true;
  }
  const item = entry.structuredPayload;
  if (item?.type === "command_execution") {
    // The exit code outranks text in the output or the command itself.
    if (item.exitCode !== undefined) return item.exitCode !== 0;
    if (item.outputIndicatesFailure) return true;
    if (item.output && toolOutputIndicatesFailure(item.output.slice(0, 32_768))) {
      return true;
    }
  }
  const output = includeCommand
    ? [entry.detail, entry.command].filter(Boolean).join("\n")
    : (entry.detail ?? "");
  return output.length > 0 && toolOutputIndicatesFailure(output);
}

// Rows are re-derived on every timeline update but entries are reused while
// their item is unchanged, so these per-entry checks are computed once.
const entryChecks = new WeakMap<
  WorkLogPresentationEntry,
  {
    failure?: boolean;
    displayFailure?: boolean;
    action?: ToolGroupAction;
    media?: ToolMedia | null;
  }
>();

function checksFor(entry: WorkLogPresentationEntry) {
  let checks = entryChecks.get(entry);
  if (!checks) {
    checks = {};
    entryChecks.set(entry, checks);
  }
  return checks;
}

export function workEntryIndicatesToolFailure(entry: WorkLogPresentationEntry): boolean {
  return (checksFor(entry).failure ??= workEntryIndicatesToolFailureFromOutput(entry, true));
}

export function workEntryDisplayIndicatesToolFailure(entry: WorkLogPresentationEntry): boolean {
  return (checksFor(entry).displayFailure ??= workEntryIndicatesToolFailureFromOutput(
    entry,
    false,
  ));
}

export function workEntryIsFoldableTrailingActivity(entry: WorkLogPresentationEntry): boolean {
  return entry.toolLifecycleStatus !== "inProgress" && !workEntryDisplayIndicatesToolFailure(entry);
}

/** Decides whether the row can show a success marker. */
export function workEntryIndicatesToolSuccess(entry: WorkLogPresentationEntry): boolean {
  return (
    workLogEntryIsToolLike(entry) &&
    !workEntryIndicatesToolFailure(entry) &&
    entry.tone !== "thinking" &&
    entry.toolLifecycleStatus !== "idle" &&
    entry.toolLifecycleStatus !== "inProgress" &&
    entry.toolLifecycleStatus !== "stopped"
  );
}

const HIDEABLE_TOOL_CALL_ITEM_TYPES: ReadonlySet<WorkLogPresentationEntry["itemType"]> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
]);

export function workEntryHiddenByToolCallVisibility(
  entry: WorkLogPresentationEntry,
  visibility: ToolCallVisibility,
): boolean {
  if (visibility === "showAll" || !HIDEABLE_TOOL_CALL_ITEM_TYPES.has(entry.itemType)) return false;
  if (visibility !== "hideSuccessful") return true;
  return entry.toolLifecycleStatus === "completed" && !workEntryDisplayIndicatesToolFailure(entry);
}

function workLogEntryIsLocalCodeSearchForAction(entry: WorkLogPresentationEntry): boolean {
  return (
    entry.itemType === "file_search" ||
    (entry.itemType === "web_search" &&
      /\bgrep\b/i.test(normalizeCompactToolLabel(entry.toolTitle ?? entry.label)))
  );
}

export function workLogEntryIsLocalCodeSearch(entry: WorkLogPresentationEntry): boolean {
  const title = normalizeCompactToolLabel(entry.toolTitle ?? entry.label);
  return (
    workLogEntryIsLocalCodeSearchForAction(entry) ||
    (entry.itemType === "dynamic_tool" && /^(?:grep|glob|find[-\s]+files)$/i.test(title))
  );
}

export function toolGroupAction(entry: WorkLogPresentationEntry): ToolGroupAction {
  return (checksFor(entry).action ??= computeToolGroupAction(entry));
}

function computeToolGroupAction(entry: WorkLogPresentationEntry): ToolGroupAction {
  if (entry.itemType === "thread_created") return "thread-create";
  const presentation = resolveWorkEntryToolPresentation(entry);
  if (presentation?.action !== undefined) return presentation.action;
  if (presentation?.icon === "browser") return "browser";
  if (presentation?.icon === "device") return "device";
  if (entry.requestKind === "file-read" || entry.viewedImagePath !== undefined) return "read";
  if (entry.itemType === "approval_request" || entry.itemType === "user_input_request") {
    return workLogEntryIsToolLike(entry) ? "other" : "update";
  }
  const item = entry.structuredPayload;
  if (item?.type === "file_search" && item.title && item.pattern) {
    // File globs and content searches historically share the same wire item type.
    const globLabel = formatSearchToolLabel({ globPattern: item.pattern });
    if (globLabel && (item.title === globLabel || item.title.startsWith(`${globLabel} in `))) {
      return "file-search";
    }
  }
  const data = asRecord(entry.toolData) ?? {};
  const toolName =
    item?.type === "dynamic_tool"
      ? item.toolName
      : typeof data.toolName === "string"
        ? data.toolName
        : entry.toolTitle;
  // These find files by name; the other searches read what is in them.
  if (/^(?:glob|find(?:[-\s]+files)?)$/iu.test(toolName ?? "")) return "file-search";
  const classified = classifyToolActivity({
    itemType:
      entry.itemType === "command_execution" ||
      entry.itemType === "file_change" ||
      entry.itemType === "web_search"
        ? entry.itemType
        : entry.itemType === "dynamic_tool"
          ? "dynamic_tool_call"
          : undefined,
    title: entry.toolTitle ?? entry.label,
    data: {
      ...data,
      ...(toolName ? { toolName } : {}),
    },
  });
  if (classified === "read") return "read";
  if (classified === "file_change" || entry.itemType === "file_change") return "edit";
  if (classified === "command" || entry.itemType === "command_execution" || entry.command) {
    return "command";
  }
  if (classified === "search") {
    return entry.itemType === "web_search" && !workLogEntryIsLocalCodeSearchForAction(entry)
      ? "search"
      : "code-search";
  }
  if (workLogEntryIsLocalCodeSearchForAction(entry)) return "code-search";
  if (entry.itemType === "web_search") return "search";
  if ((entry.changedFiles?.length ?? 0) > 0) return "edit";
  return workLogEntryIsToolLike(entry) ? "other" : "update";
}

export function workEntryViewedImagePath(entry: WorkLogPresentationEntry): string | null {
  // The file may not exist until the call runs, and an open row never retries a failed asset URL.
  return entry.toolLifecycleStatus === "failed" || entry.toolLifecycleStatus === "inProgress"
    ? null
    : viewedImagePathOf(entry);
}

// Timeline rows and galleries use the image href as their identity. Include the snapshot
// there so two revisions of one path stay distinct, without changing the tool's file path.
const VIEWED_IMAGE_ATTACHMENT = /^t3-attachment:\/\/([a-z0-9_-]+)\//i;

function viewedImagePathOf(entry: WorkLogPresentationEntry): string | null {
  const path =
    viewedImagePreviewPath(entry.viewedImagePath) ??
    (toolGroupAction(entry) === "read" ? viewedImagePreviewPath(entry.detail) : undefined) ??
    null;
  const item = entry.structuredPayload;
  return path && item?.type === "dynamic_tool" && item.viewedImageAttachmentId
    ? `t3-attachment://${item.viewedImageAttachmentId}/${path}`
    : path;
}

/** A file the agent looked at, watched or listened to. */
export interface OpenedMedia {
  readonly kind: ToolMediaKind;
  readonly path: string;
  /** Only running steps opened it. An image may not exist yet; show a placeholder, not a request. */
  readonly pending: boolean;
  /** When it was opened: a bare name can mean the last upload before this. */
  readonly ordinal?: number | undefined;
}

function openedMediaOf(entry: WorkLogPresentationEntry) {
  const image = viewedImagePathOf(entry);
  if (image !== null) return { kind: "image", path: image } as const;
  const media = workEntryMedia(entry);
  return media?.path !== undefined && media.kind !== "image"
    ? { kind: media.kind, path: media.path }
    : null;
}

/**
 * The media that says all there is to say about a step, so a gallery can stand for it. An SVG is
 * read as its source, and a failed step has an error to show.
 */
export function workEntryShownMedia(entry: WorkLogPresentationEntry): ToolMediaKind | null {
  const opened = openedMediaOf(entry);
  return opened === null ||
    /\.svg$/iu.test(opened.path) ||
    workEntryDisplayIndicatesToolFailure(entry)
    ? null
    : opened.kind;
}

/** Distinct media the agent opened across steps, in order. */
export function workEntriesOpenedMedia(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): OpenedMedia[] {
  const media = new Map<string, OpenedMedia>();
  for (const entry of entries) {
    if (workEntryDisplayIndicatesToolFailure(entry)) continue;
    const opened = openedMediaOf(entry);
    if (opened === null) continue;
    const key = `${opened.kind}:${opened.path}`;
    const known = media.get(key);
    const pending = entry.toolLifecycleStatus === "inProgress";
    media.set(key, {
      ...opened,
      pending: (known?.pending ?? true) && pending,
      ordinal: known?.ordinal ?? entry.structuredPayload?.ordinal,
    });
  }
  return [...media.values()];
}

const OPENED_MEDIA_NAMES = 4;
const OPENED_MEDIA_NAMES_LENGTH = 64;
const OPENED_MEDIA_NAME_LENGTH = 24;
const LONE_MEDIA_NAME_LENGTH = 48;

/** Cuts a long name in its middle: the start says what it is, the end tells it from its siblings. */
function shortenedFileName(name: string, length: number): string {
  const characters = Array.from(name);
  if (characters.length <= length) return name;
  const extension = /\.[a-z0-9]{1,5}$/iu.exec(name)?.[0] ?? "";
  const tail = Math.floor(length / 4);
  const end = characters.length - extension.length;
  return `${characters.slice(0, length - extension.length - tail - 1).join("")}…${characters
    .slice(end - tail, end)
    .join("")}${extension}`;
}

/** What a gallery calls its files: their names, or null when only a count reads well. */
export function openedMediaNames(media: ReadonlyArray<OpenedMedia>): string | null {
  if (media.length > OPENED_MEDIA_NAMES) return null;
  const names = media.map(({ path }) =>
    shortenedFileName(
      fileDisplayName(path),
      media.length === 1 ? LONE_MEDIA_NAME_LENGTH : OPENED_MEDIA_NAME_LENGTH,
    ),
  );
  const list = names.join(", ");
  return new Set(names).size < names.length || Array.from(list).length > OPENED_MEDIA_NAMES_LENGTH
    ? null
    : list;
}

/** Distinct images the agent opened across a tool group, in viewing order. */
export function workEntriesViewedImagePaths(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): string[] {
  return workEntriesViewedImages(entries).flatMap(({ path, pending }) => (pending ? [] : path));
}

export interface ViewedImage {
  readonly path: string;
  /** Only running Reads opened it, so its file may not exist yet; show a placeholder, not a request. */
  readonly pending: boolean;
}

/** {@link workEntriesViewedImagePaths}, plus the images a running Read is opening. */
export function workEntriesViewedImages(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): ViewedImage[] {
  const pendingByPath = new Map<string, boolean>();
  for (const entry of entries) {
    if (entry.toolLifecycleStatus === "failed") continue;
    const path = viewedImagePathOf(entry);
    if (path === null) continue;
    const pending = entry.toolLifecycleStatus === "inProgress";
    pendingByPath.set(path, (pendingByPath.get(path) ?? true) && pending);
  }
  return [...pendingByPath].map(([path, pending]) => ({ path, pending }));
}

export interface ViewedImageAsset {
  readonly resource: Extract<AssetResource, { readonly _tag: "media-file" | "attachment" }>;
  readonly alt: string;
  readonly srcFragment: string;
}

/**
 * A tool reports the literal path it read, not a markdown destination. Escape what markdown
 * resolution would decode or split off, so a name like Grok's `sessions/%2FUsers...` survives.
 */
export function viewedImageMarkdownSource(href: string): string {
  const path = href.replace(VIEWED_IMAGE_ATTACHMENT, "");
  return /^file:/i.test(path) ? path : path.replace(/[%#?]/g, encodeURIComponent);
}

/**
 * The host expands `~` in a path a tool reported. Markdown blocks it: a link the model writes
 * never means the home folder of the machine that shows it.
 */
export function homeMediaResource(path: string, threadId: ThreadId) {
  return /^~[/\\]/u.test(path) ? ({ _tag: "media-file", threadId, path } as const) : null;
}

export function resolveViewedImageAsset(
  path: string,
  input: {
    readonly threadId: ThreadId;
    readonly workspaceRoot?: string | null | undefined;
  },
): ViewedImageAsset | null {
  const home = homeMediaResource(path, input.threadId);
  if (home) return { resource: home, alt: fileDisplayName(path), srcFragment: "" };
  const source = viewedImageMarkdownSource(path);
  const attachmentId = VIEWED_IMAGE_ATTACHMENT.exec(path)?.[1];
  if (attachmentId) {
    const alt = fileBasename(markdownDestinationHostPath(source) ?? source).trim();
    return {
      resource: { _tag: "attachment", attachmentId, fileName: alt.slice(0, 255) },
      alt,
      srcFragment: "",
    };
  }
  const imageSource = classifyMarkdownImageSource(source, input.workspaceRoot ?? ".");
  if (imageSource._tag !== "WorkspaceFile") return null;
  const resolvedFilePath =
    input.workspaceRoot == null && imageSource.path.startsWith("./")
      ? imageSource.path.slice(2)
      : imageSource.path;

  const media = resolveMediaSource(source, {
    threadId: input.threadId,
    workspaceRoot: input.workspaceRoot,
    resolvedFilePath,
  });
  if (media === null || media.access !== "environment") return null;
  return { resource: media.resource, alt: media.name, srcFragment: media.srcFragment };
}

function toolGroupEntryFiles(
  action: "edit" | "read",
  entry: WorkLogPresentationEntry,
): ReadonlyArray<string> {
  if (action === "edit") return entry.changedFiles ?? [];
  const item = entry.structuredPayload;
  return collectToolFilePaths(
    item?.type === "dynamic_tool" ? { input: item.input } : entry.toolData,
  );
}

/** A lone file is named; several are counted. */
function mediaGroupLabel(
  kind: ToolMediaKind,
  entries: ReadonlyArray<WorkLogPresentationEntry>,
  resolve: M,
): string {
  const media = entries.map((entry) => workEntryMedia(entry)!);
  const paths = new Set(media.flatMap(({ path }) => path ?? []));
  const count = paths.size + media.filter(({ path }) => path === undefined).length;
  const [path] = paths;
  if (count === 1 && (path === undefined || fileDisplayName(path).length <= SUMMARY_PATTERN_LENGTH))
    return formatMediaToolLabel(
      media[0]!,
      entries.some((entry) => entry.toolLifecycleStatus === "inProgress"),
      resolve,
    );
  switch (kind) {
    case "image":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Viewed ${{ count }} image`,
            other: part`Viewed ${{ count }} images`,
          },
        )}`,
      );
    case "video":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Watched ${{ count }} video`,
            other: part`Watched ${{ count }} videos`,
          },
        )}`,
      );
    case "audio":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Listened to ${{ count }} sound clip`,
            other: part`Listened to ${{ count }} sound clips`,
          },
        )}`,
      );
  }
}

function toolGroupActionCount(
  action: ToolGroupAction,
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): number {
  if (action !== "edit" && action !== "read") return entries.length;
  const files = new Set<string>();
  let entriesWithoutFiles = 0;
  for (const entry of entries) {
    const entryFiles = toolGroupEntryFiles(action, entry);
    if (entryFiles.length === 0) {
      entriesWithoutFiles += 1;
    } else {
      for (const file of entryFiles) files.add(file);
    }
  }
  return files.size + entriesWithoutFiles;
}

function toolGroupActionLabel(action: ToolGroupAction, count: number, resolve: M): string {
  switch (action) {
    case "link-pr":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Linked ${{ count }} pull request`,
            other: part`Linked ${{ count }} pull requests`,
          },
        )}`,
      );
    case "unlink-pr":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Unlinked ${{ count }} pull request`,
            other: part`Unlinked ${{ count }} pull requests`,
          },
        )}`,
      );
    case "watch-pr":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Watching ${{ count }} pull request`,
            other: part`Watching ${{ count }} pull requests`,
          },
        )}`,
      );
    case "unwatch-pr":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Stopped watching ${{ count }} pull request`,
            other: part`Stopped watching ${{ count }} pull requests`,
          },
        )}`,
      );
    case "list-prs":
      return resolve(
        msg`${plural(
          { count },
          {
            "=1": "Checked linked pull requests",
            other: part`Checked linked pull requests ${{ count }} times`,
          },
        )}`,
      );
    case "read":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Read ${{ count }} file`,
            other: part`Read ${{ count }} files`,
          },
        )}`,
      );
    case "edit":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Changed ${{ count }} file`,
            other: part`Changed ${{ count }} files`,
          },
        )}`,
      );
    case "command":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Ran ${{ count }} command`,
            other: part`Ran ${{ count }} commands`,
          },
        )}`,
      );
    case "thread-create":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Created ${{ count }} thread`,
            other: part`Created ${{ count }} threads`,
          },
        )}`,
      );
    case "device":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Used device controls ${{ count }} time`,
            other: part`Used device controls ${{ count }} times`,
          },
        )}`,
      );
    case "browser":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Used browser ${{ count }} time`,
            other: part`Used browser ${{ count }} times`,
          },
        )}`,
      );
    case "search":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Searched the web`,
            other: part`Searched the web ${{ count }} times`,
          },
        )}`,
      );
    case "file-search":
      return resolve(msg("Searched files"));
    case "code-search":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Searched code`,
            other: part`Searched code ${{ count }} times`,
          },
        )}`,
      );
    case "other":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Used ${{ count }} tool`,
            other: part`Used ${{ count }} tools`,
          },
        )}`,
      );
    case "update":
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Received ${{ count }} update`,
            other: part`Received ${{ count }} updates`,
          },
        )}`,
      );
  }
}

function joinClauses(items: ReadonlyArray<string>, resolve: M): string {
  if (items.length < 2) return items[0] ?? "";
  if (items.length === 2) {
    return resolve(msg`${{ first: items[0]! }} and ${{ second: items[1]! }}`);
  }
  return resolve(msg`${{ items: items.slice(0, -1).join(", ") }}, and ${{ last: items.at(-1)! }}`);
}

function t3ToolSummaryCall(entry: WorkLogPresentationEntry): T3ToolSummaryCall {
  return {
    input: workEntryToolInput(entry),
    output: workEntryToolOutput(entry),
    outcome:
      entry.toolLifecycleStatus === "failed" ||
      entry.toolLifecycleStatus === "declined" ||
      entry.tone === "error"
        ? "failed"
        : entry.toolLifecycleStatus === "completed"
          ? "completed"
          : "unfinished",
  };
}

function summaryActionPriority(
  action: ToolGroupAction | ToolMediaKind | T3McpToolSummaryAction,
): number {
  switch (action) {
    case "command":
    case "edit":
    case "delegate":
    case "task-cancel":
    case "thread-create":
    case "thread-send":
    case "thread-broadcast":
    case "thread-interrupt":
    case "workflow-stop":
    case "background-wait":
    case "schedule-create":
    case "schedule-update":
    case "schedule-delete":
    case "schedule-run":
    case "thread-configure":
    case "thread-fork":
    case "thread-merge":
    case "thread-organize":
    case "thread-update":
    case "queue-edit":
    case "queue-cancel":
    case "queue-reorder":
    case "queue-steer":
    case "question-respond":
    case "worktree-handoff":
    case "project-create":
    case "project-update":
    case "project-delete":
    case "project-clone":
    case "environment-update":
    case "theme-set":
    case "mcp-server-update":
    case "mcp-server-remove":
    case "attachment-prepare":
    case "attachment-discard":
    case "attachment-send":
      return 0;
    case "other":
    case "update":
    case "tool-search":
      return 2;
    default:
      return 1;
  }
}

// An approval answers another step in the group; counting it would add a phantom "used 1 tool".
function summarizedSteps(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): ReadonlyArray<WorkLogPresentationEntry> {
  const steps = entries.filter((entry) => entry.itemType !== "approval_request");
  return steps.length > 0 ? steps : entries;
}

function toolGroupLabel(
  action: ToolGroupAction,
  entries: ReadonlyArray<WorkLogPresentationEntry>,
  resolve: M,
): string {
  const pattern = entries.length === 1 ? searchedPattern(entries[0]!) : undefined;
  return pattern !== undefined &&
    pattern.length <= SUMMARY_PATTERN_LENGTH &&
    !pattern.includes("\n")
    ? resolve(msg`Searched for ${{ pattern }}`)
    : toolGroupActionLabel(action, toolGroupActionCount(action, entries), resolve);
}

export function summarizeToolGroup(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
  resolve: M = mFallback,
  locale?: string,
): {
  summary: string;
  hasFailure: boolean;
} {
  const toolEntries = entries.filter((entry) => entry.itemType !== "reasoning");
  if (entries.length > 0 && toolEntries.length === 0) {
    return {
      summary:
        entries.length === 1
          ? resolve(msg({ context: "noun, a reasoning step" })`Thought`)
          : resolve(msg`Thought (×${{ count: entries.length }})`),
      hasFailure: false,
    };
  }
  entries = summarizedSteps(toolEntries);
  const groups = new Map<
    ToolGroupAction | ToolMediaKind | T3McpToolSummaryAction,
    {
      action: ToolGroupAction;
      t3Action: T3McpToolSummaryAction | null;
      media: ToolMediaKind | undefined;
      entries: WorkLogPresentationEntry[];
    }
  >();
  const sources = new Map<string, ToolActivitySource>();
  for (const entry of entries) {
    const t3Action = resolveT3McpSummaryAction(
      workEntryToolName(entry),
      t3ToolSummaryCall(entry).input,
    );
    const media = workEntryMedia(entry)?.kind;
    if (entry.toolSource && t3Action === null && media === undefined) {
      sources.set(entry.toolSource.key, entry.toolSource);
      continue;
    }
    const action = toolGroupAction(entry);
    const key = t3Action ?? media ?? action;
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else groups.set(key, { action, t3Action, media, entries: [entry] });
  }
  const summaries = [...groups].map(([action, group], index) => ({
    index,
    count: group.entries.length,
    priority: summaryActionPriority(action),
    ...(group.t3Action
      ? summarizeT3ToolCalls(group.t3Action, group.entries.map(t3ToolSummaryCall), resolve)
      : {
          label: group.media
            ? mediaGroupLabel(group.media, group.entries, resolve)
            : toolGroupLabel(group.action, group.entries, resolve),
          failedCount: group.entries.filter(workEntryDisplayIndicatesToolFailure).length,
        }),
  }));
  const selected = [...summaries]
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);
  const labels = selected.map(({ label }) => label);
  if (sources.size > 0) {
    const sourceValues = [...sources.values()];
    const sourceNames = [...new Set(sourceValues.map((source) => source.name))];
    const names = joinClauses(sourceNames, resolve);
    const allIntegrations = sourceValues.every((source) => source.kind === "integration");
    labels.unshift(
      allIntegrations
        ? resolve(
            msg`${plural(
              { count: sourceNames.length },
              {
                "=1": part`Used ${{ names }} integration`,
                other: part`Used ${{ names }} integrations`,
              },
            )}`,
          )
        : resolve(msg`Used ${{ names }}`),
    );
  }
  const sourcedCount = entries.filter(
    (entry) =>
      entry.toolSource !== undefined &&
      workEntryMedia(entry) === undefined &&
      resolveT3McpToolDefinition(workEntryToolName(entry)) === null,
  ).length;
  const remainingCount =
    entries.length - sourcedCount - selected.reduce((count, group) => count + group.count, 0);
  if (remainingCount > 0) {
    labels.push(
      resolve(
        msg`${plural(
          { count: remainingCount },
          {
            one: part`Performed ${{ count: remainingCount }} other action`,
            other: part`Performed ${{ count: remainingCount }} other actions`,
          },
        )}`,
      ),
    );
  }
  // German capitalizes nouns mid-sentence, so only the non-noun starts in the German
  // catalog's summary labels are lowercased; keep this list in step with that catalog.
  const isGerman = /^de(?:-|$)/i.test(locale ?? "");
  const lowercaseGermanLead =
    /^(?:An|Auf|Nach|Beobachtet|Eingereihte|Geplante|Offene|Verknüpft(?:e)?|Versucht|Set up)\b/u;
  const sentenceLabels = labels.map((label, index) =>
    index === 0 || (isGerman && !lowercaseGermanLead.test(label))
      ? label
      : label.charAt(0).toLowerCase() + label.slice(1),
  );
  const summary = joinClauses(sentenceLabels, resolve);
  return { summary, hasFailure: summaries.some((group) => group.failedCount > 0) };
}

export function toolGroupSummaryKind(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): ToolGroupSummaryKind {
  const toolEntries = entries.filter((entry) => entry.itemType !== "reasoning");
  if (entries.length > 0 && toolEntries.length === 0) return "reasoning";
  entries = summarizedSteps(toolEntries);
  if (
    entries.length > 0 &&
    entries.every((entry) => resolveWorkEntryToolPresentation(entry)?.icon === "pull-request")
  )
    return "pull-request";
  const mediaKinds = new Set(entries.map((entry) => workEntryMedia(entry)?.kind));
  const [mediaKind] = mediaKinds;
  if (mediaKinds.size === 1 && mediaKind !== undefined) return mediaKind;
  const actions = new Set(
    entries.map((entry) => (workEntryMedia(entry) ? "read" : toolGroupAction(entry))),
  );
  if (actions.size !== 1)
    return [...actions].every((action) => EXPLORE_ACTIONS.has(action)) ? "code-search" : "mixed";
  const action = actions.values().next().value!;
  if (action !== "other") return action;
  const fallbackKinds = new Set(
    entries.map((entry): ToolGroupSummaryKind => {
      if (entry.itemType === "dynamic_tool") return "dynamic-tool";
      if (entry.itemType === "subagent") return "agent-tool";
      if (entry.tone === "thinking") return "agent-tool";
      if (entry.tone === "tool") return "tone-tool";
      return "other";
    }),
  );
  return fallbackKinds.size === 1 ? fallbackKinds.values().next().value! : "mixed";
}

const isBlank = (char: string) => char === "" || /\s/.test(char);
const isPunctuation = (char: string) => /[\p{P}\p{S}]/u.test(char);
const isPathSeparator = (char: string) => char === "/" || char === "\\";

// Removes the `**` pairs Markdown reads as bold and keeps code spans, exponents (`2**3`) and
// globstars (`src/**`). A pair whose ends could both be literal is bold around one word, or around
// a path with no other asterisk in it (`**/my dir/**`), unless its paragraph has another globstar:
// `**/*.ts, **/foo/** and dist/**` is three globs.
function stripBoldMarkers(text: string): string {
  if (!text.includes("**")) return text;
  const codeSpans = [...text.matchAll(/(?<!`)(`+)(?!`)[^]*?(?<!`)\1(?!`)/g)].map(
    (match) => [match.index, match.index + match[0].length] as const,
  );
  const removed = new Set<number>();
  let pathPairs: number[] = [];
  let pathRuns: number[] = [];
  let openers: Array<{
    index: number;
    end: number;
    certain: boolean;
    path: boolean;
    unclosed: boolean;
  }> = [];
  let scanned = 0;
  // A thought is read while it streams, so bold that has not closed yet is still bold.
  const endParagraph = () => {
    for (const opener of openers) if (opener.unclosed) removed.add(opener.index);
    if (pathRuns.every((index) => removed.has(index) || pathPairs.includes(index))) {
      for (const index of pathPairs) removed.add(index);
    }
    openers = [];
    pathPairs = [];
    pathRuns = [];
  };
  for (const match of text.matchAll(/(?<!\*)\*{2,3}(?!\*)/g)) {
    const index = match.index;
    const end = index + match[0].length;
    if (codeSpans.some(([start, stop]) => index > start && index < stop)) continue;
    if (/\n[ \t]*\n/.test(text.slice(scanned, index))) endParagraph();
    scanned = end;
    const prev = text[index - 1] ?? "";
    const next = text[end] ?? "";
    if (isPathSeparator(prev) || isPathSeparator(next)) pathRuns.push(index);
    // A backslash escapes the asterisk after it.
    if (prev === "\\" || (prev === "/" && isPathSeparator(next))) continue;
    const leftFlanking =
      !isBlank(next) && (!isPunctuation(next) || isBlank(prev) || isPunctuation(prev));
    const rightFlanking =
      !isBlank(prev) && (!isPunctuation(prev) || isBlank(next) || isPunctuation(next));
    const opener = openers.at(-1);
    if (opener && rightFlanking) {
      const inner = text.slice(opener.end, index);
      const certain = opener.certain || (!leftFlanking && prev !== "/");
      const aroundPath = opener.path && prev === "/" && !inner.includes("*");
      if (certain || !/\s/.test(inner) || aroundPath) {
        if (!certain && aroundPath) pathPairs.push(opener.index, index);
        else removed.add(opener.index).add(index);
        openers.pop();
        continue;
      }
    }
    if (!leftFlanking) continue;
    openers.push({
      index,
      end,
      // After a closing bracket it is an exponent: `(a+b)**2`.
      certain: !rightFlanking && !isPathSeparator(next) && !/[)\]}]/.test(prev),
      path: !rightFlanking && isPathSeparator(next),
      unclosed: isBlank(prev) && /[\p{L}\p{N}`]/u.test(next),
    });
  }
  endParagraph();
  let stripped = "";
  let from = 0;
  for (const index of [...removed].sort((a, b) => a - b)) {
    stripped += text.slice(from, index);
    from = index + 2;
  }
  return stripped + text.slice(from);
}

export function liveThoughtLine(markdown: string): string {
  const heading = /^\s*\*\*([^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)/.exec(markdown)?.[1];
  const text = stripBoldMarkers(
    (heading ?? markdown)
      .replace(/!?\[([^\]]*)\]\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)/g, "$1")
      .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, ""),
  )
    .replace(/`+|~~/g, "")
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+)(?<!\s)\*(?![\w*])/g, "$1$2")
    .replace(/(^|\W)_(?![\s_])((?:[^_\n]|(?<=\w)_(?=\w))+)(?<![\s_])_(?!\w)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (heading !== undefined) return text;
  // CJK sentences end in full-width marks with no space after them.
  const end = /[.?!]["'”’)]?(?=\s)|[。！？]["'”’）」』]?/.exec(text);
  return end ? text.slice(0, end.index + end[0].length) : text;
}
