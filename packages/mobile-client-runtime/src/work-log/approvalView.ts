import type { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import { resolveT3McpToolDefinition } from "@t3tools/mobile-shared/t3McpToolPresentation";
import { mFallback, msg, type M, type Msg } from "gt-i18n";

import { approvalTextParts, type ThreadPendingApproval } from "../state/threadRequests.ts";
import { commandHeadline, scriptPrograms, type ScriptProgram } from "./commandLabel.ts";

export interface ApprovalEdit {
  readonly removed: string;
  readonly added: string;
}

export interface ApprovalArgument {
  readonly name: string;
  readonly value: string;
}

export interface ApprovalView {
  readonly kind: "command" | "code" | "edit" | "write" | "tool" | "text";
  /** What is about to happen, in a few words: "Run a command". */
  readonly title: string;
  /** The file it touches. */
  readonly path?: string | undefined;
  /** The agent's own words for the step. */
  readonly purpose?: string | undefined;
  /** Where it runs. */
  readonly folder?: string | undefined;
  /** What will run or be written, with its real line breaks. */
  readonly body: string;
  /** Set when `body` is code in a language of its own. */
  readonly language?: string | undefined;
  readonly edits: ReadonlyArray<ApprovalEdit>;
  readonly programs: ReadonlyArray<ScriptProgram>;
  /** Every argument not shown above. Nothing the agent sent is left out without a word. */
  readonly args: ReadonlyArray<ApprovalArgument>;
  /** Characters the server left out because the request was too long to send. */
  readonly omitted: number;
}

const COMMAND_TOOLS = new Set(["bash", "shell", "powershell", "terminal", "exec"]);
const EDIT_TOOLS = new Set(["edit", "ast_edit", "multiedit", "apply_patch"]);
const PURPOSE_KEYS = ["i", "_i", "description"];
const CODE_LANGUAGES: Readonly<Record<string, { name: string; grammar: string }>> = {
  py: { name: "Python", grammar: "python" },
  js: { name: "JavaScript", grammar: "javascript" },
};
const OMITTED = /\n\.\.\. (\d+) more characters not shown \(sha256 [0-9a-f]+\)$/u;

/** Files a patch names itself, for edit tools whose arguments carry no path of their own. */
const PATCHED_FILE = /^(?:@@:open|\*\*\* (?:Add|Update|Delete) File:) (.+)$/gmu;

type Arguments = Readonly<Record<string, unknown>>;

function parseObject(text: string): Arguments | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Arguments)
      : null;
  } catch {
    return null;
  }
}

/** Closes the string, lists and objects a cut left open. */
function parseCutObject(text: string): Arguments | null {
  const closers: string[] = [];
  let inString = false;
  let escaping = false;
  for (const character of text) {
    if (escaping) escaping = false;
    else if (inString && character === "\\") escaping = true;
    else if (character === '"') inString = !inString;
    else if (inString) continue;
    else if (character === "{") closers.unshift("}");
    else if (character === "[") closers.unshift("]");
    else if (character === "}" || character === "]") closers.shift();
  }
  const end = closers.join("");
  const start = inString ? text.replace(escaping ? /\\$/u : /\\u[0-9a-f]{0,3}$/iu, "") : text;
  for (const ending of inString ? ['"', '": null'] : ["", " null", ": null"]) {
    const value = parseObject(start.replace(inString ? /$^/u : /,\s*$/u, "") + ending + end);
    if (value) return value;
  }
  return null;
}

function parseArguments(detail: string): { args: Arguments; omitted: number } | null {
  if (!detail.startsWith("{")) return null;
  const cut = OMITTED.exec(detail);
  if (cut) {
    const args = parseCutObject(detail.slice(0, cut.index));
    return args && { args, omitted: Number(cut[1]) };
  }
  const args = parseObject(detail);
  // Text that does not come back the same, such as a key sent twice, is shown as it was sent.
  return args && [JSON.stringify(args), JSON.stringify(args, null, 2)].includes(detail)
    ? { args, omitted: 0 }
    : null;
}

function argumentText(value: unknown): string {
  if (typeof value === "string") return value;
  const text = JSON.stringify(value);
  return text.length > 72 ? JSON.stringify(value, null, 2) : text;
}

/** One line outside the request's box, with the characters a screen would not draw named. */
function drawn(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const { parts } = approvalTextParts(text);
  return parts.map((part) => part.text).join("");
}

function editOf(value: unknown): ApprovalEdit | null {
  if (typeof value !== "object" || value === null) return null;
  const edit = value as Arguments;
  const removed = edit.oldText ?? edit.old_string;
  const added = edit.newText ?? edit.new_string;
  return typeof removed === "string" && typeof added === "string" && Object.keys(edit).length === 2
    ? { removed, added }
    : null;
}

const REQUEST_TITLES = {
  command: msg("Run a command"),
  "file-change": msg("Change a file"),
  "file-read": msg("Read a file"),
  permission: msg("Give an app permission"),
  "mcp-elicitation": msg("App access request"),
} satisfies Record<ProviderRequestKind, string | Msg>;

/**
 * An approval as something to read. Agents that send their tool's arguments as JSON get the
 * command, file or arguments laid out; any other request keeps its text.
 */
export function approvalView(
  approval: Pick<ThreadPendingApproval, "requestKind" | "detail" | "title">,
  resolve: M = mFallback,
): ApprovalView {
  const { requestKind, detail = "" } = approval;
  const toolName = /^Allow (\S+)\?$/u.exec(approval.title ?? "")?.[1];
  // Any other title is a question an extension asks in its own words.
  const question = toolName ? undefined : drawn(approval.title);
  const view = { edits: [], programs: [], args: [], omitted: 0 };
  const parsed = parseArguments(detail);
  if (parsed === null) {
    const command = requestKind === "command" && detail.length > 0;
    return {
      ...view,
      kind: command ? "command" : "text",
      title: question ?? resolve(REQUEST_TITLES[requestKind]),
      body: detail === question ? "" : detail,
      ...(command
        ? { folder: drawn(commandHeadline(detail).folder), programs: scriptPrograms(detail) }
        : {}),
    };
  }

  const { args, omitted } = parsed;
  const name = toolName?.toLowerCase() ?? (requestKind === "command" ? "bash" : "");
  const shown = new Set<string>();
  const take = (...keys: ReadonlyArray<string>): string | undefined => {
    for (const key of keys) {
      const value = args[key];
      if (typeof value !== "string" || value.trim() === "") continue;
      shown.add(key);
      return value;
    }
    return undefined;
  };
  const rest = (): ApprovalArgument[] =>
    Object.entries(args)
      .filter(([key]) => !shown.has(key))
      .map(([key, value]) => ({ name: drawn(key) ?? "", value: argumentText(value) }));
  const purpose = drawn(take(...PURPOSE_KEYS));

  if (COMMAND_TOOLS.has(name) && typeof args.command === "string") {
    const body = take("command") ?? "";
    const folder = take("cwd", "workdir") ?? commandHeadline(body).folder;
    return {
      ...view,
      kind: "command",
      title: resolve(REQUEST_TITLES.command),
      purpose,
      folder: drawn(folder),
      body,
      programs: scriptPrograms(body),
      args: rest(),
      omitted,
    };
  }
  if (name === "eval" && typeof args.code === "string") {
    const body = take("code") ?? "";
    const code = take("language", "lang") ?? "";
    const known = CODE_LANGUAGES[code];
    const language = known?.name ?? (drawn(code) || "code");
    return {
      ...view,
      kind: "code",
      title: resolve(msg`Run ${{ language }}`),
      purpose: purpose ?? drawn(take("title")),
      body,
      language: known?.grammar,
      args: rest(),
      omitted,
    };
  }
  if (EDIT_TOOLS.has(name) || name === "write") {
    const path = take("path", "file_path");
    const body = take("content", "input", "patch", "diff") ?? "";
    const [first, ...others] = Array.from(body.matchAll(PATCHED_FILE), (match) => match[1]!.trim());
    const patched = first && others.length > 0 ? `${first} +${others.length}` : first;
    const list = Array.isArray(args.edits) ? args.edits.map(editOf) : [];
    const edits = list.filter((edit) => edit !== null);
    if (edits.length > 0 && edits.length === list.length) shown.add("edits");
    else edits.length = 0;
    return {
      ...view,
      kind: name === "write" ? "write" : "edit",
      title: resolve(name === "write" ? msg("Write a file") : msg("Edit a file")),
      path: drawn(path ?? patched),
      purpose,
      body,
      edits,
      args: rest(),
      omitted,
    };
  }
  const tool =
    toolName &&
    drawn(
      resolveT3McpToolDefinition(toolName)?.displayName ??
        toolName.replace(/^mcp__(.+?)__(.+)$/u, "$1 · $2"),
    );
  return {
    ...view,
    kind: "tool",
    title: tool
      ? resolve(msg`Use ${{ tool }}`)
      : (question ?? resolve(REQUEST_TITLES[requestKind])),
    purpose,
    body: "",
    args: rest(),
    omitted,
  };
}

/** The command in a request that came as its tool's arguments, else the request's own text. */
export function requestedCommand(prompt: string): string {
  const command = parseArguments(prompt)?.args.command;
  return typeof command === "string" ? command : prompt;
}

/** What a request says as one row of the trace, or null when its own text already reads well. */
export function approvalRow(
  item: {
    requestKind: ProviderRequestKind;
    prompt?: string | undefined;
    title?: string | null | undefined;
  },
  resolve: M = mFallback,
): { label: string; detail?: string } | null {
  if (!item.prompt || parseArguments(item.prompt) === null) return null;
  const view = approvalView(
    {
      requestKind: item.requestKind,
      detail: item.prompt,
      ...(item.title ? { title: item.title } : {}),
    },
    resolve,
  );
  const detail = view.purpose ?? view.path ?? view.body;
  return { label: view.title, ...(detail ? { detail } : {}) };
}
