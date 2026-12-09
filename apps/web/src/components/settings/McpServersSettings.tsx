import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  mcpServerTransportSummary,
  suggestMcpServerName,
  type AgentMcpServer,
  type EnvironmentId,
  type McpServerConfig,
  type McpServerOAuth,
  type McpServerTransport,
  type McpServerVariable,
  type McpServers,
} from "@t3tools/contracts";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import {
  formatAgentSourcesCompact,
  formatAgentSourcesDetail,
  groupConfiguredMcpServers,
  isAgentMcpServerImported,
  sortAgentMcpServers,
  validMcpServerSettings,
} from "./mcpServerForm.logic";

function createServerName(servers: McpServers): string {
  let suffix = 1;
  let name = "mcp-server";
  while (Object.hasOwn(servers, name)) {
    suffix += 1;
    name = `mcp-server-${suffix}`;
  }
  return name;
}

function preserveVariableSource(variable: McpServerVariable, server: string): McpServerVariable {
  if (!variable.sensitive || !variable.valueRedacted || variable.value.length > 0) {
    return variable;
  }
  return {
    ...variable,
    storedAs: variable.storedAs ?? { server, variable: variable.name },
  };
}

function preserveConfigSecretSources(config: McpServerConfig, server: string): McpServerConfig {
  const transport = config.transport;
  if (transport.type === "stdio") {
    return {
      ...config,
      transport: {
        ...transport,
        env: transport.env.map((variable) => preserveVariableSource(variable, server)),
      },
    };
  }
  return {
    ...config,
    transport: {
      ...transport,
      headers: transport.headers.map((variable) => preserveVariableSource(variable, server)),
      ...(transport.oauth?.clientSecret === undefined
        ? {}
        : {
            oauth: {
              ...transport.oauth,
              clientSecret: preserveVariableSource(transport.oauth.clientSecret, server),
            },
          }),
    },
  };
}

function emptyTransport(type: "stdio" | "http"): McpServerTransport {
  return type === "stdio"
    ? { type: "stdio", command: "", args: [], env: [] }
    : { type: "http", url: "", headers: [] };
}

function VariableList({
  serverName,
  label,
  variables,
  onChange,
}: {
  readonly serverName: string;
  readonly label: string;
  readonly variables: ReadonlyArray<McpServerVariable>;
  readonly onChange: (variables: ReadonlyArray<McpServerVariable>) => void;
}) {
  const update = (index: number, patch: Partial<McpServerVariable>) =>
    onChange(
      variables.map((variable, variableIndex) => {
        if (variableIndex !== index) return variable;
        const next = { ...variable, ...patch };
        if (
          patch.name !== undefined &&
          patch.name !== variable.name &&
          variable.sensitive &&
          variable.valueRedacted &&
          variable.value.length === 0
        ) {
          return {
            ...next,
            storedAs: variable.storedAs ?? { server: serverName, variable: variable.name },
          };
        }
        return next;
      }),
    );
  const add = () => onChange([...variables, { name: "", value: "", sensitive: false }]);

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>{label}</Label>
        <Button type="button" size="xs" variant="outline" onClick={add}>
          <PlusIcon aria-hidden /> Add {label.toLowerCase().replace(/s$/, "")}
        </Button>
      </div>
      {variables.map((variable, index) => (
        <div
          key={`${index}-${variable.name}`}
          className="grid gap-2 rounded-lg border border-border/50 p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto_auto] sm:items-center"
        >
          <Input
            size="sm"
            autoComplete="off"
            placeholder="Name"
            aria-label={`${label} name ${index + 1}`}
            value={variable.name}
            onChange={(event) => update(index, { name: event.target.value })}
          />
          <Input
            size="sm"
            autoComplete="new-password"
            type={variable.sensitive ? "password" : "text"}
            placeholder={
              variable.valueRedacted ? "Stored securely; enter a new value to replace" : "Value"
            }
            aria-label={`${label} value ${index + 1}`}
            value={variable.value}
            onChange={(event) => update(index, { value: event.target.value })}
          />
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch
              checked={variable.sensitive}
              onCheckedChange={(sensitive) => update(index, { sensitive: Boolean(sensitive) })}
              aria-label={`Store ${variable.name || label.toLowerCase()} as a secret`}
            />
            Secret
          </label>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={`Remove ${label.toLowerCase().replace(/s$/, "")} ${index + 1}`}
            onClick={() =>
              onChange(variables.filter((_, variableIndex) => variableIndex !== index))
            }
          >
            <Trash2Icon aria-hidden />
          </Button>
        </div>
      ))}
    </div>
  );
}

function RegisteredOAuthClient({
  value,
  serverName,
  onChange,
}: {
  readonly value: McpServerOAuth;
  readonly serverName: string;
  readonly onChange: (value: McpServerOAuth | undefined) => void;
}) {
  const clientSecret = value.clientSecret ?? {
    name: "clientSecret",
    value: "",
    sensitive: true,
  };
  return (
    <div className="grid gap-2 rounded-lg border border-border/50 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Registered OAuth client</p>
        <Button type="button" size="xs" variant="ghost" onClick={() => onChange(undefined)}>
          Remove client
        </Button>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`mcp-oauth-client-${serverName}`}>Client ID</Label>
        <Input
          id={`mcp-oauth-client-${serverName}`}
          size="sm"
          autoComplete="off"
          value={value.clientId}
          onChange={(event) => onChange({ ...value, clientId: event.target.value })}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`mcp-oauth-secret-${serverName}`}>Client secret (optional)</Label>
        <div className="flex gap-2">
          <Input
            id={`mcp-oauth-secret-${serverName}`}
            size="sm"
            type="password"
            autoComplete="new-password"
            placeholder={
              clientSecret.valueRedacted
                ? "Stored securely; enter a new value to replace"
                : "Not set"
            }
            value={clientSecret.value}
            onChange={(event) =>
              onChange({
                ...value,
                clientSecret: { ...clientSecret, value: event.target.value, sensitive: true },
              })
            }
          />
          {value.clientSecret ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onChange({ clientId: value.clientId })}
            >
              Remove secret
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          The secret is write-only and stored in this environment’s KM secret store.
        </p>
      </div>
    </div>
  );
}

export function McpServersSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const saved = useEnvironmentSettings(environmentId, (settings) => settings.mcpServers);
  const canConfigure = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canDiscoverAgents = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const agentServersQuery = useEnvironmentQuery(
    canDiscoverAgents && typeof serverEnvironment.agentMcpServers === "function"
      ? serverEnvironment.agentMcpServers({ environmentId, input: {} })
      : null,
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save MCP server settings",
    reportFailure: false,
  });
  const [draft, setDraft] = useState<McpServers | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly kind: "success" | "error";
    readonly message: string;
  } | null>(null);
  const servers = draft ?? saved;
  const isValid = validMcpServerSettings(servers);
  const groupedServers = groupConfiguredMcpServers(servers);
  const discoveredServers = sortAgentMcpServers(agentServersQuery.data?.servers ?? [], servers);
  const updateServers = (update: (current: McpServers) => McpServers) => {
    setFeedback(null);
    setDraft((current) => update(current ?? saved));
  };

  const renameServer = (oldName: string, nextName: string) =>
    updateServers((current) => {
      if (
        oldName === nextName ||
        !Object.hasOwn(current, oldName) ||
        Object.hasOwn(current, nextName)
      ) {
        return current;
      }
      const { [oldName]: config, ...rest } = current;
      if (config === undefined) return current;
      return { ...rest, [nextName]: preserveConfigSecretSources(config, oldName) };
    });

  const save = async () => {
    if (!canConfigure || draft === null || !isValid || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      // The patch upserts per server, so a removed or renamed server is sent as null.
      const removed = Object.keys(saved).filter((name) => !Object.hasOwn(servers, name));
      const result = await updateSettings({
        environmentId,
        input: {
          patch: {
            mcpServers: {
              ...Object.fromEntries(removed.map((name) => [name, null])),
              ...servers,
            },
          },
        },
      });
      if (result._tag === "Failure") {
        setFeedback({ kind: "error", message: "Could not save MCP server settings." });
      } else {
        setDraft(null);
        setFeedback({ kind: "success", message: "MCP server settings saved." });
      }
    } finally {
      setSaving(false);
    }
  };

  const addServer = () =>
    updateServers((current) => ({
      ...current,
      [createServerName(current)]: {
        enabled: true,
        transport: emptyTransport("stdio"),
      },
    }));

  const importAgentServer = (server: AgentMcpServer) => {
    const transport = server.transport;
    if (transport === undefined) return;
    updateServers((current) => {
      const nextName = suggestMcpServerName(server.name, new Set(Object.keys(current)));
      return {
        ...current,
        [nextName]: {
          enabled: true,
          transport,
        },
      };
    });
  };

  return (
    <form
      className="grid gap-4 px-3 py-3 sm:px-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">
        Configure servers for agents in this environment. Mark credentials as secret to store them
        in the KM secret store; saved secret values are never shown again.
      </p>
      {groupedServers.length > 0 ? (
        <div className="rounded-xl border border-border/60">
          <div className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto] gap-3 border-b border-border/50 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
            <span>Server</span>
            <span>Address</span>
            <span>Status</span>
          </div>
          {groupedServers.map((group) => (
            <div key={group.group}>
              {groupedServers.length > 1 ? (
                <p className="border-b border-border/40 bg-muted/30 px-3 py-1 text-[11px] font-medium text-muted-foreground">
                  {group.group === "enabled" ? "Enabled" : "Disabled"}
                </p>
              ) : null}
              {group.entries.map(([serverName, config]) => (
                <div
                  key={serverName}
                  className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto] items-center gap-3 border-b border-border/40 px-3 py-1.5 text-xs last:border-b-0"
                >
                  <span className="truncate font-mono font-medium">{serverName}</span>
                  <span className="truncate font-mono text-muted-foreground">
                    {mcpServerTransportSummary(config.transport) || "—"}
                  </span>
                  <span className="text-muted-foreground">
                    {config.enabled ? "Enabled" : "Disabled"}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
      <fieldset disabled={!canConfigure || saving} className="contents">
        {Object.entries(servers).map(([serverName, config]) => (
          <div key={serverName} className="grid gap-3 rounded-xl border border-border/60 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                size="sm"
                autoComplete="off"
                aria-label="MCP server name"
                value={serverName}
                onChange={(event) => renameServer(serverName, event.target.value)}
                className="max-w-64 font-mono"
              />
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch
                  checked={config.enabled}
                  aria-label={`Enable ${serverName}`}
                  onCheckedChange={(enabled) =>
                    updateServers((current) => ({
                      ...current,
                      [serverName]: { ...config, enabled: Boolean(enabled) },
                    }))
                  }
                />
                Enabled
              </label>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="ml-auto"
                onClick={() =>
                  updateServers((current) => {
                    const { [serverName]: _removed, ...rest } = current;
                    return rest;
                  })
                }
              >
                Remove server
              </Button>
            </div>
            <label className="grid gap-1.5 text-sm">
              Transport
              <Select
                value={config.transport.type}
                onValueChange={(type) => {
                  if (type !== "stdio" && type !== "http") return;
                  updateServers((current) => ({
                    ...current,
                    [serverName]: { ...config, transport: emptyTransport(type) },
                  }));
                }}
              >
                <SelectTrigger size="sm" aria-label={`Transport for ${serverName}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="stdio">Command (stdio)</SelectItem>
                  <SelectItem value="http">HTTP</SelectItem>
                </SelectPopup>
              </Select>
            </label>
            {config.transport.type === "stdio" ? (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={`mcp-command-${serverName}`}>Command</Label>
                  <Input
                    id={`mcp-command-${serverName}`}
                    size="sm"
                    autoComplete="off"
                    font="mono"
                    value={config.transport.command}
                    onChange={(event) => {
                      const command = event.target.value;
                      updateServers((current) => ({
                        ...current,
                        [serverName]: {
                          ...config,
                          transport: { ...config.transport, command },
                        },
                      }));
                    }}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`mcp-args-${serverName}`}>Arguments (one per line)</Label>
                  <Textarea
                    id={`mcp-args-${serverName}`}
                    size="sm"
                    className="font-mono text-xs"
                    value={config.transport.args.join("\n")}
                    onChange={(event) => {
                      const args = event.target.value === "" ? [] : event.target.value.split("\n");
                      updateServers((current) => ({
                        ...current,
                        [serverName]: { ...config, transport: { ...config.transport, args } },
                      }));
                    }}
                  />
                </div>
                <VariableList
                  serverName={serverName}
                  label="Environment variables"
                  variables={config.transport.env}
                  onChange={(env) =>
                    updateServers((current) => ({
                      ...current,
                      [serverName]: { ...config, transport: { ...config.transport, env } },
                    }))
                  }
                />
              </>
            ) : (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={`mcp-url-${serverName}`}>Server URL</Label>
                  <Input
                    id={`mcp-url-${serverName}`}
                    size="sm"
                    type="text"
                    autoComplete="url"
                    value={config.transport.url}
                    onChange={(event) => {
                      const url = event.target.value;
                      updateServers((current) => ({
                        ...current,
                        [serverName]: { ...config, transport: { ...config.transport, url } },
                      }));
                    }}
                  />
                </div>
                <VariableList
                  serverName={serverName}
                  label="Headers"
                  variables={config.transport.headers}
                  onChange={(headers) =>
                    updateServers((current) => ({
                      ...current,
                      [serverName]: { ...config, transport: { ...config.transport, headers } },
                    }))
                  }
                />
                {config.transport.oauth ? (
                  <RegisteredOAuthClient
                    serverName={serverName}
                    value={config.transport.oauth}
                    onChange={(oauth) =>
                      updateServers((current) => ({
                        ...current,
                        [serverName]: {
                          ...config,
                          transport:
                            oauth === undefined
                              ? config.transport.type === "http"
                                ? {
                                    type: "http",
                                    url: config.transport.url,
                                    headers: config.transport.headers,
                                  }
                                : config.transport
                              : { ...config.transport, oauth },
                        },
                      }))
                    }
                  />
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      updateServers((current) => ({
                        ...current,
                        [serverName]: {
                          ...config,
                          transport: {
                            ...config.transport,
                            oauth: { clientId: "" },
                          },
                        },
                      }))
                    }
                  >
                    <PlusIcon aria-hidden /> Register OAuth client
                  </Button>
                )}
              </>
            )}
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button type="button" size="xs" variant="outline" onClick={addServer}>
            <PlusIcon aria-hidden /> Add server
          </Button>
          <div className="flex items-center gap-3">
            {feedback ? (
              <p
                className={
                  feedback.kind === "error"
                    ? "text-xs text-destructive"
                    : "text-xs text-muted-foreground"
                }
                role={feedback.kind === "error" ? "alert" : "status"}
              >
                {feedback.message}
              </p>
            ) : !isValid ? (
              <p className="text-xs text-muted-foreground" role="status">
                Enter a valid name and complete every server's required fields before saving.
              </p>
            ) : null}
            <Button
              type="submit"
              size="xs"
              disabled={!canConfigure || draft === null || !isValid || saving}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
        {discoveredServers.length > 0 ? (
          <section className="grid gap-2 border-t border-border/60 pt-4">
            <div>
              <h3 className="text-sm font-medium">From agent configs</h3>
              <p className="text-xs text-muted-foreground">
                Import servers configured in Claude, Codex, Cursor, Kiro, Antigravity or fx. Written
                secrets stay behind for you to enter again.
              </p>
            </div>
            <div className="rounded-xl border border-border/60">
              <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_minmax(0,10rem)_auto] gap-3 border-b border-border/50 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                <span>Server</span>
                <span>Address</span>
                <span>From</span>
                <span>Action</span>
              </div>
              {discoveredServers.map((server, index) => {
                const imported = isAgentMcpServerImported(server, servers);
                const summary =
                  server.transport !== undefined
                    ? mcpServerTransportSummary(server.transport)
                    : server.unsupported === "sse"
                      ? "Unsupported SSE transport"
                      : "Unsupported";
                const notices = [
                  ...(server.valuesToEnter.length > 0
                    ? [`Re-enter: ${server.valuesToEnter.join(", ")}`]
                    : []),
                  ...(server.dropped.length > 0 ? [`Omitted: ${server.dropped.join(", ")}`] : []),
                ];
                return (
                  <div
                    key={`${server.name}-${index}`}
                    className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_minmax(0,10rem)_auto] items-center gap-3 border-b border-border/40 px-3 py-2 text-xs last:border-b-0"
                  >
                    <span className="truncate font-mono font-medium">{server.name}</span>
                    <div className="min-w-0">
                      <p className="truncate font-mono text-muted-foreground">{summary}</p>
                      {notices.length > 0 ? (
                        <p className="truncate text-[11px] text-muted-foreground">
                          {notices.join(" · ")}
                        </p>
                      ) : null}
                    </div>
                    <span
                      className="truncate text-muted-foreground"
                      title={formatAgentSourcesDetail(server.sources)}
                    >
                      {formatAgentSourcesCompact(server.sources)}
                    </span>
                    {server.transport === undefined ? (
                      <span className="text-muted-foreground">Unsupported</span>
                    ) : imported ? (
                      <span className="text-muted-foreground">Added</span>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        aria-label={`Import ${server.name}`}
                        onClick={() => importAgentServer(server)}
                      >
                        Import
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}
      </fieldset>
    </form>
  );
}
