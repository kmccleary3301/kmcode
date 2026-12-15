/** OMP model-role bindings in config.yml and the harness's recent model history. */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- OMP config and SQLite access use native async file APIs outside Effect programs.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- OMP config and SQLite access use native async file APIs outside Effect programs.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- OMP config and SQLite access use native async file APIs outside Effect programs.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as DateTime from "effect/DateTime";
import { Document, isMap, isScalar, parseDocument } from "yaml";
import {
  ProviderModelRoleError,
  type ProviderModelRoleBinding,
  type ProviderModelUsage,
} from "@t3tools/contracts";

/** OMP built-in roles, in the order the picker lists them. */
export const BUILT_IN_MODEL_ROLES: ReadonlyArray<string> = [
  "default",
  "smol",
  "slow",
  "plan",
  "task",
  "advisor",
  "vision",
  "designer",
  "commit",
  "tiny",
];

const THINKING_LEVELS: Readonly<Record<string, true>> = {
  minimal: true,
  low: true,
  medium: true,
  high: true,
  xhigh: true,
  max: true,
  auto: true,
};
const ROLE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const MODEL_PATTERN = /^[^\s,/]+\/[^\s,]+$/u;

export interface ParsedModelRoleSelector {
  readonly model: string | null;
  readonly thinkingLevel: string | null;
  readonly aliasOf: string | null;
}

export interface ModelRolesSnapshot {
  readonly roles: ReadonlyArray<ProviderModelRoleBinding>;
  readonly configPath: string;
}

/** Parses `provider/model[:level]`, `@role[:level]`, `*`, or a fallback chain. */
export function parseModelRoleSelector(selector: string | null): ParsedModelRoleSelector {
  const first = selector?.split(",")[0]?.trim() ?? "";
  if (first.length === 0) return { model: null, thinkingLevel: null, aliasOf: null };
  const colon = first.lastIndexOf(":");
  const suffix = colon < 0 ? "" : first.slice(colon + 1).trim();
  const level = THINKING_LEVELS[suffix] === true ? suffix : null;
  const base = level === null ? first : first.slice(0, colon).trim();
  if (base === "*") return { model: null, thinkingLevel: level, aliasOf: "default" };
  if (base.startsWith("@")) {
    const target = base.slice(1).trim();
    return { model: null, thinkingLevel: level, aliasOf: target.length > 0 ? target : null };
  }
  return { model: base.length > 0 ? base : null, thinkingLevel: level, aliasOf: null };
}

function ioError(action: "read" | "write"): ProviderModelRoleError {
  return new ProviderModelRoleError({
    code: "io",
    message: `Could not ${action} OMP model role configuration.`,
  });
}

async function loadConfigDocument(configPath: string): Promise<Document | null> {
  let content: string;
  try {
    content = await NodeFSP.readFile(configPath, "utf8");
  } catch (cause) {
    if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT") {
      return null;
    }
    throw ioError("read");
  }
  const doc = parseDocument(content);
  const parseError = doc.errors[0];
  if (parseError !== undefined) {
    throw new ProviderModelRoleError({
      code: "invalid",
      message: "OMP model role configuration contains invalid YAML.",
    });
  }
  return doc;
}

/** Built-ins are always present; valid custom roles follow config order. */
function rolesFromDocument(doc: Document | null): ReadonlyArray<ProviderModelRoleBinding> {
  const configured: Array<readonly [string, string | null]> = [];
  const node = doc?.get("modelRoles");
  if (isMap(node)) {
    for (const pair of node.items) {
      const role = String(isScalar(pair.key) ? pair.key.value : pair.key);
      const raw = isScalar(pair.value) ? pair.value.value : pair.value;
      const selector = typeof raw === "string" ? raw.trim() : "";
      configured.push([role, selector.length > 0 ? selector : null]);
    }
  }
  const selectors = new Map(configured);
  const toBinding = (role: string, builtIn: boolean): ProviderModelRoleBinding => {
    const selector = selectors.get(role) ?? null;
    return { role, builtIn, selector, ...parseModelRoleSelector(selector) };
  };
  return [
    ...BUILT_IN_MODEL_ROLES.map((role) => toBinding(role, true)),
    ...configured
      .filter(([role]) => !BUILT_IN_MODEL_ROLES.includes(role) && ROLE_ID_PATTERN.test(role))
      .map(([role]) => toBinding(role, false)),
  ];
}

export async function readModelRoles(agentDir: string): Promise<ModelRolesSnapshot> {
  const configPath = NodePath.join(agentDir, "config.yml");
  return { roles: rolesFromDocument(await loadConfigDocument(configPath)), configPath };
}

const writeQueues = new Map<string, Promise<unknown>>();

/** Serialize read-modify-write cycles per config file. */
function enqueueWrite<T>(configPath: string, task: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(configPath) ?? Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.catch(() => undefined);
  writeQueues.set(configPath, settled);
  void settled.then(() => {
    if (writeQueues.get(configPath) === settled) writeQueues.delete(configPath);
  });
  return run;
}

async function writeDocumentAtomically(configPath: string, doc: Document): Promise<void> {
  const mode = await NodeFSP.stat(configPath).then(
    (stat) => stat.mode & 0o777,
    () => undefined,
  );
  const tempPath = `${configPath}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await NodeFSP.mkdir(NodePath.dirname(configPath), { recursive: true });
    await NodeFSP.writeFile(
      tempPath,
      doc.toString(),
      mode === undefined ? "utf8" : { encoding: "utf8", mode },
    );
    await NodeFSP.rename(tempPath, configPath);
  } catch {
    await NodeFSP.rm(tempPath, { force: true });
    throw ioError("write");
  }
}

/** Binds or unbinds one OMP role, preserving YAML comments and fallback entries. */
export async function writeModelRole(
  agentDir: string,
  role: string,
  model: string | null,
  thinkingLevel?: string | null,
): Promise<ModelRolesSnapshot> {
  const invalidReason = !ROLE_ID_PATTERN.test(role)
    ? "Role names may contain only letters, numbers, underscores, and hyphens."
    : model !== null && !MODEL_PATTERN.test(model)
      ? "Model selectors must be provider/model without spaces or commas."
      : thinkingLevel && THINKING_LEVELS[thinkingLevel] !== true
        ? "The requested thinking level is not supported by OMP."
        : null;
  if (invalidReason !== null) {
    throw new ProviderModelRoleError({ code: "invalid", message: invalidReason });
  }
  const configPath = NodePath.join(agentDir, "config.yml");

  return enqueueWrite(configPath, async () => {
    const doc = (await loadConfigDocument(configPath)) ?? new Document({});
    const existing = doc.get("modelRoles", true);
    const rolesMap = isMap(existing) ? existing : null;
    if (rolesMap === null && existing != null && !(isScalar(existing) && existing.value == null)) {
      throw new ProviderModelRoleError({
        code: "invalid",
        message: "The OMP modelRoles setting must be a mapping.",
      });
    }

    if (model === null) {
      if (rolesMap === null || !rolesMap.has(role)) {
        return { roles: rolesFromDocument(doc), configPath };
      }
      rolesMap.delete(role);
    } else {
      if (rolesMap === null) doc.set("modelRoles", doc.createNode({}));
      const previous = rolesMap?.get(role);
      const fallbacks =
        typeof previous === "string"
          ? previous
              .split(",")
              .slice(1)
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0)
          : [];
      const primary = thinkingLevel ? `${model}:${thinkingLevel}` : model;
      doc.setIn(["modelRoles", role], [primary, ...fallbacks].join(", "));
    }
    await writeDocumentAtomically(configPath, doc);
    return { roles: rolesFromDocument(doc), configPath };
  });
}

/** OMP's model usage history, most recent first; absent or locked databases are empty. */
export async function readRecentModels(
  agentDir: string,
  limit = 24,
): Promise<ReadonlyArray<ProviderModelUsage>> {
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    db = new NodeSqlite.DatabaseSync(NodePath.join(agentDir, "agent.db"), { readOnly: true });
    const rows = db
      .prepare("SELECT model_key, last_used_at FROM model_usage ORDER BY last_used_at DESC LIMIT ?")
      .all(limit);
    return rows.flatMap((row) => {
      const model = typeof row.model_key === "string" ? row.model_key.trim() : "";
      const seconds = Number(row.last_used_at);
      return model.length > 0 && Number.isFinite(seconds)
        ? [{ model, usedAt: DateTime.formatIso(DateTime.makeUnsafe(seconds * 1000)) }]
        : [];
    });
  } catch {
    return [];
  } finally {
    db?.close();
  }
}
