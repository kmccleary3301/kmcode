import {
  McpServerConfig,
  McpServerName,
  suggestMcpServerName,
  type AgentMcpServer,
  type AgentMcpServerSource,
  type McpServerTransport,
  type McpServers,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isValidServerName = Schema.is(McpServerName);
const isValidServerConfigSchema = Schema.is(McpServerConfig);

// The server expands `${NAME}`, `${NAME:-default}` and `${env:NAME}` when a session starts.
const ENVIRONMENT_REFERENCE = /\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}/g;

/** Whether `url` is an http(s) URL once expanded. A leading reference can supply the scheme. */
export function isMcpHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.search(ENVIRONMENT_REFERENCE) === 0) return true;
  // A port needs digits, but a numeric last host label (`mcp.0`) is parsed as a bad IPv4.
  const filled = trimmed.replace(ENVIRONMENT_REFERENCE, (_, offset: number) =>
    /:\d*$/.test(trimmed.slice(0, offset)) ? "0" : "x",
  );
  return URL.canParse(filled) && /^https?:$/.test(new URL(filled).protocol);
}

export function isValidMcpServerConfig(config: McpServerConfig): boolean {
  if (!isValidServerConfigSchema(config)) return false;
  if (config.transport.type === "http") {
    return isMcpHttpUrl(config.transport.url);
  }
  return true;
}

export function validMcpServerSettings(servers: McpServers): boolean {
  return Object.entries(servers).every(
    ([name, config]) => isValidServerName(name) && isValidMcpServerConfig(config),
  );
}

const variablesOf = (transport: McpServerTransport) =>
  transport.type === "stdio" ? transport.env : transport.headers;

// Arguments compare one by one: `["a b"]` and `["a", "b"]` show the same command line.
export function sameMcpAddress(found: McpServerTransport, saved: McpServerTransport): boolean {
  if (found.type === "http" || saved.type === "http") {
    return found.type === "http" && saved.type === "http" && found.url === saved.url;
  }
  return (
    found.command === saved.command &&
    found.args.length === saved.args.length &&
    found.args.every((arg, index) => arg === saved.args[index])
  );
}

// Variables or headers match by name, and `${NAME}` references by value too; a written value
// is re-entered on import, so it can't be compared.
export function sameMcpVariables(found: McpServerTransport, saved: McpServerTransport): boolean {
  const ours = variablesOf(saved);
  const theirs = variablesOf(found);
  return (
    ours.length === theirs.length &&
    theirs.every((variable) =>
      ours.some(
        (own) => own.name === variable.name && (variable.sensitive || own.value === variable.value),
      ),
    )
  );
}

/**
 * Added when KM Code has the server at the same address and variables under the agent's name,
 * or the `-<n>` name an import picks when that one is taken; a different server sharing the name
 * is still offered.
 */
export function isAgentMcpServerImported(
  server: AgentMcpServer,
  configs: Readonly<Record<string, McpServerConfig>>,
): boolean {
  const transport = server.transport;
  if (transport === undefined) return false;
  const base = suggestMcpServerName(server.name, new Set());
  return Object.entries(configs).some(
    ([name, config]) =>
      (name === base ||
        (name.startsWith(`${base}-`) && /^\d+$/.test(name.slice(base.length + 1)))) &&
      sameMcpAddress(transport, config.transport) &&
      sameMcpVariables(transport, config.transport),
  );
}

export function sortAgentMcpServers(
  servers: ReadonlyArray<AgentMcpServer>,
  configs: Readonly<Record<string, McpServerConfig>>,
): ReadonlyArray<AgentMcpServer> {
  const rank = (server: AgentMcpServer) => {
    if (server.transport === undefined) return 2;
    return isAgentMcpServerImported(server, configs) ? 1 : 0;
  };
  return servers.toSorted(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
}

function projectBaseName(folder: string): string {
  const trimmed = folder.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || folder;
}

/** Short label for the From column, using project folder names instead of full paths. */
export function formatAgentSourcesCompact(sources: ReadonlyArray<AgentMcpServerSource>): string {
  const labels: Array<string> = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const label =
      source.project === undefined
        ? source.agent
        : `${source.agent} · ${projectBaseName(source.project)}`;
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  return labels.join(", ");
}

/** Full origin details for hover/focus tooltips, including full project folders and config files. */
export function formatAgentSourcesDetail(sources: ReadonlyArray<AgentMcpServerSource>): string {
  const lines: Array<string> = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const line =
      source.project === undefined
        ? `${source.agent} (${source.file})`
        : `${source.agent} · ${source.project} (${source.file})`;
    if (!seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }
  return lines.join("\n");
}

export type ConfiguredMcpServerGroup = "enabled" | "disabled";

export interface GroupedConfiguredMcpServers {
  readonly group: ConfiguredMcpServerGroup;
  readonly entries: ReadonlyArray<readonly [string, McpServerConfig]>;
}

/** Group configured MCP servers for the compact overview table: enabled first, then disabled. */
export function groupConfiguredMcpServers(
  servers: McpServers,
): ReadonlyArray<GroupedConfiguredMcpServers> {
  const enabled: Array<readonly [string, McpServerConfig]> = [];
  const disabled: Array<readonly [string, McpServerConfig]> = [];
  for (const [name, config] of Object.entries(servers)) {
    if (config.enabled) enabled.push([name, config]);
    else disabled.push([name, config]);
  }
  const byName = (
    left: readonly [string, McpServerConfig],
    right: readonly [string, McpServerConfig],
  ) => left[0].localeCompare(right[0]);
  const groups: Array<GroupedConfiguredMcpServers> = [];
  if (enabled.length > 0) groups.push({ group: "enabled", entries: enabled.toSorted(byName) });
  if (disabled.length > 0) groups.push({ group: "disabled", entries: disabled.toSorted(byName) });
  return groups;
}
