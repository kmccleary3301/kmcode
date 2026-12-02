import type {
  McpServerConfig,
  McpServerProjectOverride,
  McpServerVariable,
  ProjectSettingsOverrides,
  ServerSettings,
} from "@t3tools/contracts";

type McpServerOwner = { readonly kind: "environment" } | { readonly kind: "project"; id: string };
type ServerEntry = McpServerConfig | McpServerProjectOverride;
type VariableKind = "env" | "header" | "oauth";

interface VariableSite {
  readonly owner: McpServerOwner;
  readonly server: string;
  readonly variableKind: VariableKind;
  readonly variable: McpServerVariable;
}

const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");

function mcpServerSecretName(input: {
  readonly owner: McpServerOwner;
  readonly server: string;
  readonly variableKind: VariableKind;
  readonly variable: string;
}): string {
  const owner = input.owner.kind === "environment" ? "env" : `project-${encode(input.owner.id)}`;
  return `mcp-${owner}-${encode(input.server)}-${input.variableKind}-${encode(input.variable)}`;
}

function* variableSites(settings: ServerSettings): Generator<VariableSite> {
  const visit = function* (owner: McpServerOwner, server: string, entry: ServerEntry) {
    const transport = entry.transport;
    if (transport === undefined) return;
    if (transport.type === "stdio") {
      for (const variable of transport.env) {
        yield { owner, server, variableKind: "env", variable } satisfies VariableSite;
      }
      return;
    }
    for (const variable of transport.headers) {
      yield { owner, server, variableKind: "header", variable } satisfies VariableSite;
    }
    const clientSecret = transport.oauth?.clientSecret;
    if (clientSecret !== undefined) {
      yield { owner, server, variableKind: "oauth", variable: clientSecret } satisfies VariableSite;
    }
  };

  for (const [server, entry] of Object.entries(settings.mcpServers)) {
    yield* visit({ kind: "environment" }, server, entry);
  }
  for (const [id, overrides] of Object.entries(settings.projectSettingsOverrides)) {
    for (const [server, entry] of Object.entries(overrides.mcpServers ?? {})) {
      yield* visit({ kind: "project", id }, server, entry);
    }
  }
}

const siteSecretName = (site: VariableSite) =>
  mcpServerSecretName({
    owner: site.owner,
    server: site.server,
    variableKind: site.variableKind,
    variable: site.variable.name,
  });

function mapVariables(
  settings: ServerSettings,
  map: (site: VariableSite) => McpServerVariable,
): ServerSettings {
  const mapEntry = <Entry extends ServerEntry>(
    owner: McpServerOwner,
    server: string,
    entry: Entry,
  ): Entry => {
    const transport = entry.transport;
    if (transport === undefined) return entry;
    if (transport.type === "stdio") {
      if (transport.env.length === 0) return entry;
      return {
        ...entry,
        transport: {
          ...transport,
          env: transport.env.map((variable) =>
            map({ owner, server, variableKind: "env", variable }),
          ),
        },
      };
    }
    const clientSecret = transport.oauth?.clientSecret;
    if (transport.headers.length === 0 && clientSecret === undefined) return entry;
    return {
      ...entry,
      transport: {
        ...transport,
        headers: transport.headers.map((variable) =>
          map({ owner, server, variableKind: "header", variable }),
        ),
        ...(transport.oauth === undefined || clientSecret === undefined
          ? {}
          : {
              oauth: {
                ...transport.oauth,
                clientSecret: map({ owner, server, variableKind: "oauth", variable: clientSecret }),
              },
            }),
      },
    };
  };

  const mcpServers = Object.fromEntries(
    Object.entries(settings.mcpServers).map(([server, entry]) => [
      server,
      mapEntry({ kind: "environment" }, server, entry),
    ]),
  ) as ServerSettings["mcpServers"];
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(settings.projectSettingsOverrides).map(([id, overrides]) => [
      id,
      overrides.mcpServers === undefined
        ? overrides
        : ({
            ...overrides,
            mcpServers: Object.fromEntries(
              Object.entries(overrides.mcpServers).map(([server, entry]) => [
                server,
                mapEntry({ kind: "project", id }, server, entry),
              ]),
            ),
          } satisfies ProjectSettingsOverrides),
    ]),
  ) as ServerSettings["projectSettingsOverrides"];
  return { ...settings, mcpServers, projectSettingsOverrides };
}

/** Returns the settings shape exposed to clients, with sensitive values blanked. */
export function redactMcpServerSecrets(settings: ServerSettings): ServerSettings {
  return mapVariables(settings, ({ variable }) => {
    if (!variable.sensitive) {
      const { valueRedacted: _omit, ...rest } = variable;
      return rest;
    }
    return {
      ...variable,
      value: "",
      ...(variable.value.length > 0 || variable.valueRedacted ? { valueRedacted: true } : {}),
    };
  });
}

export type McpSecretChange =
  | { readonly kind: "write"; readonly secretName: string; readonly value: string }
  | { readonly kind: "copy"; readonly secretName: string; readonly from: string }
  | { readonly kind: "remove"; readonly secretName: string };

/** Plans secret storage changes and the redacted settings to persist. */
export function planMcpServerSecrets(
  current: ServerSettings,
  next: ServerSettings,
): { readonly settings: ServerSettings; readonly changes: ReadonlyArray<McpSecretChange> } {
  const stored = new Map<string, McpServerVariable>();
  for (const site of variableSites(current)) {
    if (site.variable.sensitive) stored.set(siteSecretName(site), site.variable);
  }
  const changes: McpSecretChange[] = [];
  const kept = new Set<string>();
  const settings = mapVariables(next, (site) => {
    const secretName = siteSecretName(site);
    const { valueRedacted: _omit, storedAs, ...plain } = site.variable;
    if (!plain.sensitive) return plain;
    const redacted = { ...plain, value: "", valueRedacted: true };
    if (plain.value.length > 0) {
      kept.add(secretName);
      changes.push({ kind: "write", secretName, value: plain.value });
      return redacted;
    }
    if (!site.variable.valueRedacted) return plain;
    const from =
      storedAs === undefined
        ? secretName
        : mcpServerSecretName({
            owner: site.owner,
            server: storedAs.server,
            variableKind: site.variableKind,
            variable: storedAs.variable,
          });
    const previous = stored.get(from);
    if (previous === undefined) return plain;
    kept.add(secretName);
    if (!previous.valueRedacted && previous.value.length > 0) {
      changes.push({ kind: "write", secretName, value: previous.value });
    } else if (from !== secretName) {
      changes.push({ kind: "copy", secretName, from });
    }
    return redacted;
  });
  for (const secretName of stored.keys()) {
    if (!kept.has(secretName)) changes.push({ kind: "remove", secretName });
  }
  return { settings, changes };
}

/** A redacted variable with no corresponding secret is shown as empty, not as saved. */
export function forgetMissingMcpServerSecrets(
  settings: ServerSettings,
  stored: ReadonlySet<string>,
): { readonly settings: ServerSettings; readonly missing: ReadonlyArray<string> } {
  const missing: string[] = [];
  const next = mapVariables(settings, (site) => {
    const { valueRedacted, ...rest } = site.variable;
    if (
      !rest.sensitive ||
      !valueRedacted ||
      rest.value.length > 0 ||
      stored.has(siteSecretName(site))
    ) {
      return site.variable;
    }
    missing.push(`${site.server} ${rest.name}`);
    return { ...rest, value: "" };
  });
  return { settings: missing.length === 0 ? settings : next, missing };
}

/** The names whose stored values must be fetched before resolving MCP servers. */
export function mcpServerSecretNames(settings: ServerSettings): ReadonlyArray<string> {
  const names: string[] = [];
  for (const site of variableSites(settings)) {
    if (
      site.variable.sensitive &&
      site.variable.valueRedacted &&
      site.variable.value.length === 0
    ) {
      names.push(siteSecretName(site));
    }
  }
  return names;
}

/** Settings with values from the secret store filled back in for server-side consumers. */
export function materializeMcpServerSecrets(
  settings: ServerSettings,
  secrets: ReadonlyMap<string, string>,
): ServerSettings {
  if (secrets.size === 0) return settings;
  return mapVariables(settings, (site) => {
    if (
      !site.variable.sensitive ||
      !site.variable.valueRedacted ||
      site.variable.value.length > 0
    ) {
      return site.variable;
    }
    return { ...site.variable, value: secrets.get(siteSecretName(site)) ?? "" };
  });
}
