# Antigravity

KM Code runs Google's official Antigravity CLI on your selected environment with
`agy acp`. Its sign-in profile is separate from your terminal or IDE. Google controls
which models and account access are available through this agent.

## Set up Antigravity

On web or desktop, open **Settings > Providers**, choose the environment that runs
your project, and enable Antigravity. If you do not already have a compatible `agy`
on `PATH`, install the managed runtime there, then choose **Sign in** and complete
the browser sign-in. Skip managed installation when a compatible `PATH` runtime is
active. Wait for T3 Code to confirm account access and load models before starting a
thread. Once the runtime is installed, you can also sign in from **Settings > Provider
accounts** in the mobile app.

Installation continues if you leave settings or reconnect. Setup requires
permission to operate the environment; update an older server if it does not offer
Antigravity setup.

### Sign in from a remote device

Google returns to a `127.0.0.1` address. It can finish directly when your browser is
on the environment's machine. From another device, the final page will usually
fail to load because the sign-in listener is on the environment.

Copy the full return address, including everything after `?`, into the return URL
field in the client where you started sign-in, then choose
**Continue**. Keep the original address; do not replace it with the server's
hostname. Only that T3 Code sign-in session can finish the attempt. If it expires,
retry sign-in and use the new link.

The return URL contains a temporary sign-in code. Paste it only into the setup
field. A successful callback page alone does not confirm account access; wait for
T3 Code's confirmation.

### Other sign-in methods

Choose **Sign-in method** in the Antigravity provider settings:

| Method                     | Credentials                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| Google account             | Personal Google sign-in in the browser                                                       |
| Gemini Enterprise          | Browser sign-in, GCP project, and GCP location                                               |
| Gemini API key             | API key; choose Connect without a browser                                                    |
| Agent Platform / Vertex AI | API key, or GCP project and location with Application Default Credentials on the environment |

The Antigravity API key field is stored in plain text in settings on the
environment. The agent uses the method and credentials selected for this instance;
ambient `GEMINI_API_KEY` and Google credential variables do not override them.
Changing the method stops the instance's sessions. Sign out before replacing an
account.

## Runtime installation

Managed installation supports Apple Silicon and Intel macOS, Linux x64 or ARM64
with glibc or musl, and Windows x64 or ARM64. Allow at least 1.25 GiB of free disk
space to download and stage an update.

### Use a manual installation

KM Code prefers a compatible `agy` on `PATH` and falls back to the managed runtime.
To pin a specific executable, install [Antigravity CLI](https://antigravity.google/docs/getting-started)
on the environment and set **Binary path** to its `agy` executable and update it
yourself. Leave the field blank to prefer a compatible `agy` on `PATH` or fall back
to the managed runtime.

## Update the runtime

Outdated standalone `PATH` installs (writable native `~/.local/bin/agy` or
`%LOCALAPPDATA%\agy\bin\agy.exe`, updated via `agy update`) and managed runtimes
update with your other providers from the sidebar **Update** button, or from
**Update Antigravity** in provider settings. Package-managed, wrapped, read-only,
or custom-path installs must be updated manually. KM Code requires Antigravity
**1.5.1+** (1.5.22+ recommended).

KM Code checks Google's CLI release channel while provider update checks are enabled.
Installing or reinstalling also checks that channel. A failed validation leaves the
previous runtime available. Running managed threads finish on their original runtime;
new sessions use the updated CLI. A custom binary path keeps using the executable you
selected.

The provider profile stays in place during the update. Google may still ask you to
sign in again; if prompted, sign in from provider settings.

## Models and threads

The model list comes from your Antigravity account and may differ from other
Antigravity apps. It can include Claude and GPT models when your plan has them.
The model picker shows only the thinking levels supported by the selected model.
A resumed thread keeps its selected model. If access to it ends, choose another
available model before continuing.

Use Antigravity's native `/plan` command for planning. T3 Code's separate Plan mode
is unavailable. Tool approvals follow [Permission modes](./permission-modes.md).
Questions with fixed choices still need one of the offered answers, even in
**Full access**.

T3 Code keeps conversation history and file diffs, but Antigravity cannot rewind
its conversation. Reverting a thread or editing and resubmitting an earlier turn
is unavailable. Continue with a follow-up message or start a new thread.

Manual context compaction is unavailable through Antigravity's ACP runtime, even
though its CLI has `/compact`. Start a new thread when you need a fresh context.

### Skills and attachments

Put project skills in `.agents/skills`. T3 Code also reads `.gemini/skills` and the
legacy `.agent/skills` directory. Among these project locations, the first copy
wins in this order: `.gemini/skills`, `.agents/skills`, `.agent/skills`. See
[commands and skills](./composer.md#commands-and-skills) for invoking them.

Skills for every project go in `~/.gemini/config/skills` or
`~/.gemini/antigravity-cli/skills`. Antigravity does not read `~/.agents/skills`,
so a skill there only appears when the project itself is your home directory.

Global MCP servers in `~/.gemini/config/mcp_config.json` are available in
Antigravity threads. A new session gives its profile MCP servers up to 10 seconds
to finish starting before the first turn. While that file lists servers,
Antigravity does not write titles or commit messages, so KM Code uses another
provider for them when one is ready.

Antigravity receives images and audio directly, and reads PDFs and text files as
documents. On macOS and Linux, the managed runtime sends MP4 videos up to 20 MiB
to Gemini models as video. Other attachments, and videos for other models or
platforms, are passed as a saved file path for the agent to inspect with its tools.

### Subagents

On web or desktop, open a batch and choose **Subagent work** to read each child's
role, prompt, and recent steps. The view is read only: you cannot message or
control individual subagents, and an idle batch does not confirm that every child
succeeded. If Antigravity did not record which children a batch started, the view
says so. See
[agent work](./thread-sidebar.md#inspect-agent-work) for where to inspect activity.

## Accounts and removal

Add an Antigravity provider instance for each Google account in
**Settings > Providers** on web or desktop. Each has its own sign-in; downloaded
runtimes are shared on the environment.

| Action                    | Effect                                                            |
| ------------------------- | ----------------------------------------------------------------- |
| Disable                   | Stops the instance's sessions and keeps its Google sign-in.       |
| Sign out                  | Stops the instance's sessions and removes its saved Google login. |
| Remove downloaded runtime | Removes the shared installation and keeps Google credentials.     |

All three keep thread history and workspace files. Sending `/logout` by itself in
a thread signs out its instance, including stopping that instance's other sessions.
Sign out, then sign in again to replace an account.

Before removing a managed runtime, disable its instances and cancel any active
installation. Clear any explicit binary path pointing into that runtime. Removal
is refused while the runtime is in use.

## Run a native goal

When your Antigravity runtime offers `/goal`, send `/goal` followed by a
verifiable objective. Antigravity keeps working until it completes the goal or
you cancel it.

Use **Stop** to interrupt a running goal, then ask Antigravity to stop pursuing it
before starting more work. Ordinary follow-ups wait until the running turn ends.
T3 Code does not support Antigravity goal status, pause, resume, or clear commands.

## Check access and troubleshoot

A server restart keeps your Google sign-in. The provider shows the saved account
until a session, a refresh, or a sign-out reports something new.

To check access and reload models, use **Refresh provider status** in web or desktop
provider settings, or **Refresh models** in mobile thread settings. If asked to
sign in again, use provider settings on web or desktop, or **Provider accounts** on mobile.

With a Google sign-in and Antigravity 1.5.22+, **Usage → Limits** shows your
Gemini and Claude/GPT allowances, read with `agy usage`. **Usage** shows tokens
and cost from Antigravity's local history.

If Google reports `SUBSCRIPTION_REQUIRED`, an account restriction, or a usage limit,
follow the provider's message and any retry time. See [Google's account plans][plans]
for eligibility.

[plans]: https://antigravity.google/docs/plans
