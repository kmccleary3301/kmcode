# MCP servers

MCP servers give agents access to tools from other services. Configure them for one server environment in **Settings → Integrations → MCP servers**. Choose the environment first; its settings are separate from other machines.

Add a server and choose **Command (stdio)** or **HTTP**. A stdio server needs a command and optional arguments; HTTP servers use a URL and may have headers. Add environment variables or headers as needed. To save a credential, mark its value **Secret** before saving. Secret values are stored in the environment's KM secret store, are not written into `settings.json`, and are never shown again. Enter a replacement value to change one, or remove its variable to delete it.

Values can name environment variables available to the server, for example `${API_TOKEN}` or `${env:API_TOKEN}`. `${API_TOKEN:-fallback}` uses the fallback when the variable is unset or empty. T3 Code checks the server process environment and, on macOS or Linux, the login-shell environment. If a required reference is missing and has no fallback, that MCP server is skipped for the agent session. Literal values stay literal; use a reference when a value should come from the environment.

## Agent-provided servers

An agent can ask you for a credential through a secret request, then use that secret when adding or updating an MCP server. Approve requests only when you recognize the service and expected use. The server configuration stores a reference to the requested secret rather than putting its value in `settings.json`. An agent can also add a server for one project or switch an inherited server off for that project.

## OAuth

For an HTTP server that requires OAuth, register an OAuth client with that service and add its client ID under **Registered OAuth client**. Add its client secret if the service issued one; it is stored as a secret. The configured client is used when an agent signs in to that MCP server.

When an agent reports that an MCP server needs sign-in, use **Sign in** on the warning in that thread. Approve access in your browser. If the browser opens a page that cannot load—often a `localhost` callback—copy the page's full address and paste it back into the sign-in dialog. This lets the environment complete sign-in even when the browser is on another device. The agent's provider session keeps the resulting credential.

Claude may report a server's sign-in warning more than once while a thread runs, but T3 Code offers the sign-in action once per server per thread. If the server asks again after a successful sign-in, use the new warning's action.

## Per-thread tool overrides

A thread can select which configured MCP servers and provider skills are available to its agent.
The selection applies to that thread, not to other threads using the same environment or project.
When a selection changes, T3 Code detaches the loaded provider session and applies the new
selection when that thread's provider session is opened again.

Claude, Codex, OpenCode, Cursor, and ACP-based providers receive the thread's configured MCP
servers. Claude, Codex, and OpenCode also apply disabled-skill selections. Cursor's SDK and ACP
do not expose a per-session skill-selection API, so those providers keep their own skill behavior.

Pi and OMP do not support per-thread user MCP servers or skill overrides. Pi core has no MCP
client; the KM extension only bridges T3 Code's scoped HTTP server. OMP runs through
`omp --mode rpc --extension ~/.t3/caches/pi-t3-mcp-extension.ts` using that same extension, not
ACP's per-session server list, so it cannot connect the thread's selected user servers. Both
providers keep their native skills and trusted-extension behavior.

## Milestone events and webhooks

MCP clients that support events can poll or subscribe to four milestone event types:
`thread.run_settled`, `thread.needs_input`, `thread.input_resolved`, and `pr.watch_wake`. They
cover a run settling, an agent waiting for input or approval, that request being resolved, or a
watched pull request waking its thread. Clients can narrow events by project or thread.
Subagent-child events are excluded by default.

Webhook callbacks must resolve to public addresses and use HTTPS by default. To permit a
trusted private host or a plain-HTTP endpoint, set `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS` in the
server environment to a comma-separated list of exact hostnames, such as
`T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS=127.0.0.1,webhook.internal`. Only allow hosts you trust;
entries also permit plain-HTTP callbacks to those hosts.
