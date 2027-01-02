import { truncate } from "@t3tools/mobile-shared/String";
import { mFallback, msg, part, plural, type M, type Msg } from "gt-i18n";
import { resolveT3McpToolDefinition } from "@t3tools/mobile-shared/t3McpToolPresentation";
import { fileChangeOperation } from "@t3tools/mobile-shared/toolActivity";
import { toolMedia, type ToolMediaKind } from "@t3tools/mobile-shared/toolMedia";
import { openedMediaNames } from "../mediaGallery.ts";
import { commandHeadline } from "./commandLabel.ts";
import {
  asRecord,
  type OpenedMedia,
  type WorkLogPresentationEntry,
  resolveWorkEntryToolPresentation,
  workEntryDisplayIndicatesToolFailure,
} from "./presentation.ts";
import { readWorkJobs, type WorkJobs } from "./backgroundWork.ts";

/** Active and settled verb per tool; the tense is the step's status. */
const TOOL_VERBS: Record<string, readonly [active: string | Msg, settled: string | Msg]> = {
  read: [msg("Reading"), msg({ context: "tool verb, past tense" })`Read`],
  edit: [msg("Editing"), msg("Edited")],
  ast_edit: [msg("Editing"), msg("Edited")],
  write: [msg("Writing"), msg("Wrote")],
  create: [msg("Creating"), msg("Created")],
  delete: [msg("Deleting"), msg("Deleted")],
  move: [msg("Moving"), msg("Moved")],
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
  task: [msg("Delegating"), msg("Delegated")],
  manage_task: [msg("Managing task"), msg("Managed task")],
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

/** The names a phone fits beside the verb. */
const NAMES_LENGTH = 32;

/** What a gallery of files of one kind says: their names, or how many there are. */
export function openedMediaStep(media: ReadonlyArray<OpenedMedia>, resolve: M = mFallback) {
  const { kind } = media[0]!;
  const count = media.length;
  const counted: Record<ToolMediaKind, () => string | Msg> = {
    image: () =>
      msg`${plural({ count }, { one: part`${{ count }} image`, other: part`${{ count }} images` })}`,
    video: () =>
      msg`${plural({ count }, { one: part`${{ count }} video`, other: part`${{ count }} videos` })}`,
    audio: () =>
      msg`${plural({ count }, { one: part`${{ count }} sound clip`, other: part`${{ count }} sound clips` })}`,
  };
  return {
    verb: resolve(MEDIA_VERBS[kind][media.every(({ pending }) => pending) ? 0 : 1]),
    object: openedMediaNames(media, NAMES_LENGTH) ?? resolve(counted[kind]()),
  };
}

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

// Providers also send unregistered tools as mcp__server__name or mcp_server_name.
// Keep the wire name in details and copies, never in the step headline.
function readableToolName(value: string): string {
  return value.replace(/\bmcp_(?:_\S+?__|[^_\s]+_)?([\w.-]+)/giu, (_, action: string) =>
    action.replace(/[_-]+/gu, " "),
  );
}

/** Verb for a tool in the tense its status implies; unknown tools read "Running x" or "Ran x". */
function toolVerb(toolName: string, running: boolean, resolve: M = mFallback): string {
  const name = toolName.trim().toLowerCase();
  const verbs = Object.hasOwn(TOOL_VERBS, name) ? TOOL_VERBS[name] : undefined;
  if (verbs !== undefined) return resolve(running ? verbs[0] : verbs[1]);
  const title = toolName.trim().replace(/^run\s+(?=\S)/iu, "");
  return running ? resolve(msg`Running ${{ name: title }}`) : resolve(msg`Ran ${{ name: title }}`);
}

// Some agents call the app's own tools from the shell, plain or in a loop that waits for a result.
const APP_TOOL_COMMAND =
  /^(?:(?:while|until|for)\b[^;]*;\s*do\s+|sleep\s+[\d.]+\w?\s*(?:;|&&)\s*)*(?:\w+=\$\()?(mcp__[\w-]+?__\w+)\b(?:\s+(?:-j|--json)\s+'([^']*)')?/u;

function appToolCommand(command: string): { name: string; input: unknown } | null {
  const [, name, json] = APP_TOOL_COMMAND.exec(commandHeadline(command).text) ?? [];
  if (name === undefined || resolveT3McpToolDefinition(name) === null) return null;
  try {
    return { name, input: json === undefined ? {} : JSON.parse(json) };
  } catch {
    // The shell filled part of it in, so only the tool is known.
    return { name, input: {} };
  }
}

interface ToolVerbObject {
  readonly verb: string;
  readonly object: string;
  /** The object is a file path: render basename bold, folder muted. */
  readonly objectIsPath: boolean;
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
  return false;
}

function localizedCount(count: number, noun: "phase" | "step", resolve: M): string {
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

function deriveToolVerbObject(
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
  const name = input.toolName
    .trim()
    .toLowerCase()
    .replace(/^run\s+/u, "");
  const raw = asRecord(input.args);
  const args = asRecord(raw?.args) ?? raw ?? {};
  const text = (key: string) => {
    const value = args[key];
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
  };
  const intent = text("i") ?? text("_i") ?? text("description");
  const deviceTool =
    name === "read" ? /^xd:\/\/([^/?#\s]+)$/u.exec(text("path") ?? "")?.[1] : undefined;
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
    case "create":
    case "delete":
    case "move":
    case "view_image": {
      const path =
        text("path") ??
        text("file_path") ??
        text("filePath") ??
        text("url") ??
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
    case "manage_task":
      object = text("title") ?? text("name") ?? "";
      break;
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
        : toolVerb(knownTool ? name : input.toolName, input.running, resolve),
    object,
    objectIsPath,
    folder,
    intent:
      intent !== undefined && intent.toLowerCase() === object.toLowerCase() ? undefined : intent,
    noMatch,
  };
}

export interface ToolStep {
  readonly verb: string;
  readonly object: string;
  readonly folder: string | undefined;
  readonly outcome: string | null;
  readonly failed: boolean;
  readonly work: WorkJobs | null;
  readonly label: string;
  readonly intent: string | undefined;
  readonly path: string | undefined;
}

function folderLabel(folder: string | undefined, root: string | null | undefined) {
  const path = folder?.replace(/[\\/]+$/u, "");
  const workspace = root?.replace(/[\\/]+$/u, "");
  if (!path || path === "." || path === workspace) return undefined;
  const inside =
    workspace && path.startsWith(workspace) && /^[\\/]/u.test(path.slice(workspace.length));
  return (inside ? path.slice(workspace.length + 1) : path).split(/[\\/]/u).slice(-2).join("/");
}

function jobSummary(work: WorkJobs, resolve: M) {
  const { jobs } = work;
  const running = jobs.filter((job) => job.status === "running").length;
  const job = jobs[0];
  const target = job?.label?.replace(/^(?:waiting for|awaiting)\s+/iu, "") || job?.id;
  const count = jobs.length;
  const object =
    count > 1
      ? work.live
        ? resolve(msg`${{ count: running }} of ${{ total: count }} jobs`)
        : resolve(msg`${{ count }} jobs`)
      : (target ?? resolve(msg("background jobs")));
  const outcome = work.interrupted
    ? resolve(msg("Stopped"))
    : work.empty
      ? resolve(msg("Nothing to wait for"))
      : work.timedOut
        ? resolve(msg("Timed out"))
        : jobs.some((job) => job.status === "failed")
          ? resolve(msg("Failed"))
          : jobs.some((job) => job.status === "stopped")
            ? resolve(msg("Stopped"))
            : running > 0 && !work.live
              ? resolve(msg("Still running"))
              : count && jobs.every((job) => job.status === "completed")
                ? resolve(msg("Completed"))
                : work.kind === "background"
                  ? resolve(msg("Background"))
                  : null;
  return { object, outcome };
}

export function workEntryStep(
  entry: WorkLogPresentationEntry,
  resolve: M = mFallback,
  options: {
    readonly workspaceRoot?: string | null | undefined;
    readonly threadTitle?: string | null | undefined;
    readonly work?: WorkJobs | null;
  } = {},
): ToolStep | null {
  const item = entry.structuredPayload;
  if (!item) return null;
  const work = options.work === undefined ? readWorkJobs(item) : options.work;
  const running = entry.toolLifecycleStatus === "inProgress";
  const failed = workEntryDisplayIndicatesToolFailure(entry);
  const stopped = entry.toolLifecycleStatus === "stopped";
  const appTool = item.type === "command_execution" ? appToolCommand(item.input) : null;
  const toolStatus = failed ? "failed" : entry.toolLifecycleStatus;
  const tool =
    item.type === "dynamic_tool"
      ? resolveWorkEntryToolPresentation(entry, undefined, resolve)
      : appTool
        ? resolveWorkEntryToolPresentation(
            {
              label: entry.label,
              toolTitle: appTool.name,
              toolData: { input: appTool.input },
              ...(toolStatus && { toolLifecycleStatus: toolStatus }),
            },
            undefined,
            resolve,
          )
        : null;
  let verb: string;
  let object = "";
  let folder: string | undefined;
  let path: string | undefined;
  let intent: string | undefined;
  let noMatch = false;
  let statusInVerb = false;
  const jobs = work && jobSummary(work, resolve);
  if (work?.kind === "wait" || work?.kind === "completion") {
    verb =
      work.kind === "completion"
        ? resolve(msg("Background job"))
        : work.live
          ? resolve(msg("Waiting for"))
          : resolve(msg("Waited for"));
    object = work.jobs[0]?.label ? jobs!.object : options.threadTitle || jobs!.object;
    if (item.type === "dynamic_tool" && !work.jobs.length) {
      const input = asRecord(item.input);
      const hint = input?.i ?? input?._i ?? input?.description;
      if (typeof hint === "string" && hint.trim())
        object = hint.trim().replace(/^(?:waiting for|awaiting)\s+/iu, "");
    }
  } else if (
    item.type === "web_search" ||
    (item.type === "dynamic_tool" && /^web[ _]?search$/iu.test(item.toolName ?? ""))
  ) {
    const input = item.type === "dynamic_tool" ? asRecord(item.input) : null;
    object =
      item.type === "web_search"
        ? (item.patterns?.join(", ") ?? "")
        : stringList(input?.query ?? input?.patterns).join(", ");
    verb = object
      ? resolve(running ? msg("Searching the web for") : msg("Searched the web for"))
      : resolve(running ? msg("Searching the web") : msg("Searched the web"));
  } else if (
    item.type === "command_execution" ||
    item.type === "file_change" ||
    item.type === "file_search" ||
    item.type === "dynamic_tool"
  ) {
    if (item.type === "command_execution" && !item.input.trim() && !item.description?.trim())
      return null;
    const name =
      item.type === "command_execution"
        ? (appTool?.name ?? "bash")
        : item.type === "file_change"
          ? item.title === "write"
            ? "write"
            : (fileChangeOperation(item) ??
              (item.diffStr?.startsWith("--- /dev/null") ? "create" : "edit"))
          : item.type === "file_search"
            ? "search"
            : (item.toolName ?? item.title);
    if (!name) return null;
    const args =
      item.type === "command_execution"
        ? (appTool?.input ?? { command: item.input })
        : item.type === "file_change"
          ? { path: firstOfMany(entry.changedFiles ?? [item.fileName]) }
          : item.type === "file_search"
            ? { pattern: item.pattern }
            : item.input;
    const words = deriveToolVerbObject(
      {
        toolName: name,
        args,
        running,
        displayName: tool?.displayName,
        result: item.type === "dynamic_tool" ? item : undefined,
        formatPath: (path) => folderLabel(path, options.workspaceRoot) ?? path,
      },
      resolve,
    );
    verb = words.verb;
    object = words.object;
    intent = words.intent;
    noMatch =
      words.noMatch ||
      (item.type === "file_search" && item.status === "completed" && item.results?.length === 0);
    folder = folderLabel(words.folder, options.workspaceRoot);
    if (words.objectIsPath && !object.includes("://")) path = object;
    if (item.type === "command_execution" && item.description?.trim()) {
      if (item.input.trim()) intent = item.description.trim();
      else object = item.description.trim();
    }
    if (item.type === "file_change" && (entry.changedFiles?.length ?? 0) > 1) path = undefined;
    if (tool) {
      const action = resolveT3McpToolDefinition(name)?.summaryAction;
      if (
        options.threadTitle &&
        (action === "thread-read" || action === "thread-send" || action === "thread-interrupt")
      ) {
        verb =
          action === "thread-read"
            ? resolve(running ? msg("Reading thread") : msg("Read thread"))
            : action === "thread-send"
              ? resolve(running ? msg("Sending to") : msg("Sent to"))
              : resolve(running ? msg("Interrupting") : msg("Interrupted"));
        object = options.threadTitle;
      } else {
        // The curated sentence already says "Failed to ..." or "Stopped ...".
        statusInVerb = failed || stopped || entry.toolLifecycleStatus === "declined";
      }
      if (action === "delegate" && !object) {
        object = stringList(asRecord(args)?.task)[0]?.split("\n")[0] ?? "";
      }
    }
  } else return null;
  if (item.status === "pending") verb = resolve(msg("Queued"));
  const outcome = statusInVerb
    ? null
    : entry.toolLifecycleStatus === "declined"
      ? resolve(msg("Declined"))
      : stopped
        ? resolve(msg("Stopped"))
        : noMatch
          ? resolve(msg("No matches"))
          : failed
            ? item.type === "command_execution" && item.exitCode !== undefined
              ? resolve(msg`Failed (exit ${{ code: item.exitCode }})`)
              : resolve(msg("Failed"))
            : (jobs?.outcome ?? null);
  const clean = (value: string) => truncate(value.replace(/\s+/gu, " ").trim(), 200);
  if (intent) intent = clean(intent);
  object = path ? clean(object) : readableToolName(clean(object));
  verb = readableToolName(clean(verb));
  if (folder) folder = truncate(clean(folder), 75);
  const suffix = [folder, outcome].filter(Boolean).join(" · ");
  const headline = [verb, object].filter(Boolean).join(" ");
  const label = suffix
    ? [truncate(headline, Math.max(24, 197 - suffix.length)), suffix].join(" · ")
    : truncate(headline, 200);
  return {
    verb,
    object,
    folder,
    outcome,
    failed: !stopped && !noMatch && (failed || !!work?.jobs.some((job) => job.status === "failed")),
    label,
    work,
    intent,
    path,
  };
}
