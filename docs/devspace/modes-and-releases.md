# DevSpace execution modes, G3 Code, and releases

These settings apply only when \`OPENBOT_DEVSPACE=1\`. The launcher
\`bun run devspace:start\` (\`bun scripts/devspace/start.ts\`) sets that flag. OS
Dev Box opens Devsist in its own native window. The window loads the local
origin with no token in the address. Use \`POST /devspace/bootstrap\` for the
one-time code and session cookie.

## Pooled subscription on a remote pod

\`\`\`sh
export OPENBOT_DEVSPACE_DATA=/data
export DEVSPACE_EXECUTION_MODE=remote
export DEVSPACE_TOKEN=...                 # this user's scoped DevSpace token
export DEVSPACE_AI_PROXY_URL=http://ai-proxy:8080
export DEVSPACE_WORKSPACES_DIR=/workspaces
export DEVSPACE_G3CODE_MCP_URL=https://api.example/v1/devbox/apps/g3-code/mcp
export DEVSPACE_G3CODE_WAKE_URL=https://api.example/v1/devbox/apps/g3-code/wake
bun scripts/devspace/start.ts
\`\`\`

Remote mode uses the pooled DevSpace subscription as the locked default. Claude
and Codex provider environments are overridden to use \`DEVSPACE_AI_PROXY_URL\` and
the user's DevSpace token, even if the user saved other provider credentials.
Mount the same user's Longhorn \`ReadWriteMany\` volume at \`/workspaces\` in both the
Devsist pod and the G3 Code pod.

## Personal subscription on the user's device

\`\`\`sh
export OPENBOT_DEVSPACE_DATA="$HOME/.local/share/devspace/openbot"
export DEVSPACE_EXECUTION_MODE=local
export DEVSPACE_WORKSPACES_DIR="$HOME/DevSpace/workspaces"
export DEVSPACE_G3CODE_MCP_URL=http://127.0.0.1:3103/mcp
export DEVSPACE_G3CODE_MCP_TOKEN=...      # token shared with the local G3 Code sidecar
bun scripts/devspace/start.ts
\`\`\`

Local mode does not require a DevSpace token or AI proxy and does not route AI
calls through the proxy. The user signs in to their own Claude or Codex account or
provides their own keys. The launcher records the original home directory in
\`DEVSPACE_USER_HOME\` before switching \`HOME\` to the isolated data directory.
Devsist links the existing \`.claude\`, \`.claude.json\`, and \`.codex\` entries into
that isolated home without copying credentials or replacing existing entries.
Switching the same data directory to remote mode removes those links.
\`CLAUDE_CONFIG_DIR\` and \`CODEX_HOME\` can point to custom provider directories.
Give both Devsist and the local G3 Code sidecar the same
\`DEVSPACE_WORKSPACES_DIR\`.

## Environment variables

| Variable | Meaning |
| --- | --- |
| \`DEVSPACE_EXECUTION_MODE\` | \`remote\` or \`local\`. Defaults to \`remote\`. |
| \`DEVSPACE_SUBSCRIPTION_MODE\` | Compatible with G3 Code: \`pooled\` means \`remote\`, \`personal\` means \`local\`. Conflicting mode settings stop startup. |
| \`DEVSPACE_TOKEN\` | Scoped DevSpace user token. Required in remote mode. |
| \`DEVSPACE_AI_PROXY_URL\` | DevSpace AI proxy base URL. Required in remote mode; ignored in local mode. |
| \`DEVSPACE_MCP_GATEWAY_URL\` | Optional DevSpace MCP gateway URL. \`MCP_GATEWAY_URL\` is an alias. |
| \`DEVSPACE_MCP_CONFIG\` | Optional generated MCP configuration file. Accepts \`http\` and \`streamable-http\`, with headers as an object or a list. The DevSpace bearer token placeholder is resolved only for trusted servers. |
| \`DEVSPACE_WORKSPACE_ROOT\` | Virtual workspace root. Defaults to \`/workspaces\`. \`WORKSPACE_ROOT\` is an alias. |
| \`DEVSPACE_SKILLS_DIR\` | Canonical skills folder. Defaults to \`/workspaces/.devspace/skills\`. Follows symbolic links. Does not copy files. |
| \`DEVSPACE_BRAIN_DIR\` | Canonical brain folder. Defaults to \`/workspaces/.devspace/brain\`. |
| \`DEVSPACE_TOKEN_FILE\` | Path to a mode \`0600\` file with a one-time \`dsh_\` hand-off ticket. Never a query string. |
| \`DEVSPACE_FRAME_ANCESTORS\` | Space-separated Dev Box origins for CSP \`frame-ancestors\`. |
| \`DEVSPACE_USER_NAME\` | Display name for the morning briefing folder label \`[username]/\`. |
| \`PORT\` | Launcher HTTP port when \`DEVSPACE_APP_ID=openbot\`. Defaults to 3198. \`HOST\` defaults to \`127.0.0.1\`. |
| \`DEVSPACE_LAUNCHER\` | Set to \`1\` so \`devspace:start\` stays in the foreground, binds \`PORT\`, and starts the Electron agent. |
| \`DEVSPACE_HTTP_PARENT\` | Set by \`devspace:start\` on the Electron child so only the parent binds \`PORT\`. |
| \`DEVSPACE_HANDOFF_URL\` | Optional full URL for \`POST\` consume. Defaults to \`{DEVSPACE_API_URL}/internal/launcher/handoff/consume\`. |
| \`DEVSPACE_WORKSPACES_DIR\` | Absolute shared folder. Defaults to \`/workspaces\` in explicit remote mode and \`DEVSPACE_USER_HOME/DevSpace/workspaces\` in local mode. |
| \`DEVSPACE_USER_HOME\` | The user's original home in local mode. Set automatically by the launcher. |
| \`DEVSPACE_API_URL\` | Optional DevSpace API base URL used to derive remote G3 Code endpoints. |
| \`DEVSPACE_G3CODE_MCP_URL\` | G3 Code streamable HTTP MCP endpoint. Local mode defaults to \`http://127.0.0.1:3103/mcp\` and requires a loopback URL. Remote mode defaults to \`{DEVSPACE_API_URL}/v1/devbox/apps/g3-code/mcp\`. |
| \`DEVSPACE_G3CODE_MCP_TOKEN\` | Token scoped to this user's G3 Code harness. |
| \`DEVSPACE_MCP_TOKEN\` | Alternative name shared with G3 Code. Remote mode falls back to \`DEVSPACE_TOKEN\`; local mode does not. |
| \`DEVSPACE_G3CODE_WAKE_URL\` | Remote wake endpoint. Defaults to \`{DEVSPACE_API_URL}/v1/devbox/apps/g3-code/wake\` when the MCP URL is also derived from \`DEVSPACE_API_URL\`. Ignored in local mode. |
| \`DEVSPACE_G3CODE_WAKE_TIMEOUT_MS\` | Time allowed to wake and connect to G3 Code, from 100 to 300000. Defaults to 60000. |
| \`DEVSPACE_G3CODE_ENABLED\` | Set to \`0\` to disable G3 Code, or \`1\` to require it. |
| \`DEVSPACE_LOCAL_PROVIDER\` | Initial local Assistant provider: \`claude\` (default) or \`codex\`. |
| \`DEVSPACE_LOCAL_MODEL\` | Initial local Assistant model. Required for Codex. |
| \`DEVSPACE_OPENBOT_CONFIG\` | Optional JSON file with non-secret settings. Environment variables override it. |
| \`DEVSPACE_OPENBOT_EXECUTABLE\` | Packaged Devsist executable for the launcher. Without it, the launcher uses the preview build. |
| \`DEVSPACE_EXPECTED_VERSION\` | Exact Devsist release expected by OS Dev Box. Startup fails if the build differs. |

The earlier names \`OPENBOT_DEVSPACE_TOKEN\`, \`OPENBOT_DEVSPACE_PROXY_BASE\`,
\`OPENBOT_DEVSPACE_MCP_GATEWAY\`, and \`OPENBOT_DEVSPACE_MCP_CONFIG\` remain supported.
If an old name and its new equivalent are both set to different values, startup
fails. A legacy launch that sets neither an execution mode nor a workspace or G3
Code endpoint keeps its previous behavior.

\`DEVSPACE_OPENBOT_CONFIG\` accepts \`executionMode\`, \`aiProxyUrl\`, \`mcpGateway\`,
\`mcpConfig\`, \`workspacesDir\`, \`g3CodeMcpUrl\`, \`g3CodeWakeUrl\`,
\`g3CodeWakeTimeoutMs\`, \`apiUrl\`, \`localProvider\`, and \`localModel\`. Pass tokens
through the environment.

## Shared workspaces and G3 Code MCP

Devsist adds the shared folder to the default Assistant's additional folders and
registers two MCP servers:

- \`devspace_workspace\`: \`list_files\`, \`read_file\`, \`write_file\`, and \`edit_file\`.
  Paths and symbolic links must stay inside the shared folder, and writes inside
  \`.git\` are refused. These tools work while G3 Code is asleep.
- \`g3code\`: \`list_threads\`, \`create_thread\`, \`send_prompt\`, and
  \`get_thread_status\`, plus \`create_parallel_threads\`.

\`create_thread\` takes a \`project\` (an id or a path in the shared folder) and an
optional \`prompt\`. \`send_prompt\` takes \`threadId\` and \`prompt\`;
\`get_thread_status\` takes \`threadId\`. \`create_parallel_threads\` accepts up to
eight tasks and sends concurrent \`create_thread\` requests with \`worktree: true\`,
so G3 Code creates a separate git worktree for each task.

Both servers are exposed through an authenticated MCP bridge bound to
\`127.0.0.1\`. Devsist saves a per-launch bridge token in its MCP database; the G3
Code token stays in memory. Listing tools does not wake G3 Code. The first tool
call connects to it.

For remote G3 Code, either:

1. Set \`DEVSPACE_G3CODE_WAKE_URL\`. Before connecting, Devsist sends
   \`POST\` to that URL with the scoped bearer token and body \`{}\`. A 2xx response
   means the wake request was accepted. Devsist then retries initialization until
   G3 Code is ready or the timeout expires.
2. Or point \`DEVSPACE_G3CODE_MCP_URL\` at a gateway that wakes the pod itself.
   Return \`503\` while the pod is starting and before forwarding the request.

If a connected remote pod goes to sleep, \`404\` or \`503\` on a tool call causes
Devsist to reconnect and retry that call once. The gateway must return these
statuses only when the original request was not delivered. Other failures after
sending a tool call are not retried automatically, to avoid creating duplicate
threads. Local mode connects directly to the sidecar and never calls a wake
endpoint.

## OS Dev Box launch, health, and releases

\`\`\`sh
bun scripts/devspace/start.ts
bun scripts/devspace/status.ts --json
bun scripts/devspace/stop.ts
\`\`\`

When Dev Box sets \`DEVSPACE_APP_ID=openbot\` or \`DEVSPACE_LAUNCHER=1\`, the
launcher stays in the foreground, prints \`devsist ready port=… origin=…\`, and
answers \`GET {origin}/health\`. Poll that URL until it returns 200. A daemon
start without those flags still prints the process id and returns. \`status.ts --json\` exits with 0 only when the process is alive, ready, has a
heartbeat no older than 10 seconds, and matches \`DEVSPACE_EXPECTED_VERSION\` if
set. The status file contains \`appId\`, \`displayName\`, \`brandSlug\`, \`version\`, \`contractVersion\`,
\`executionMode\`, \`subscription\`, \`subscriptionLocked\`, \`workspacesDir\`, and
\`g3CodeConfigured\`. It contains no tokens.

A packaged application can be launched directly with \`OPENBOT_DEVSPACE=1\`,
\`HOME={dataRoot}\`, \`OPENBOT_DEVSPACE_DATA={dataRoot}\`, and
\`--user-data-dir={dataRoot}/.config/OpenBot\`. In local mode also set
\`DEVSPACE_USER_HOME\` to the user's original home. Stop it by sending one
\`SIGTERM\` to the \`pid\` in the status file and allow 30 seconds for exit.

Generate release metadata with:

\`\`\`sh
bun scripts/devspace/release.ts --channel stable --output /tmp/openbot-release.json
bun scripts/devspace/release.ts --channel beta --image-digest sha256:<64 hex characters> \
  --artifact /path/to/OpenBot.AppImage --output /tmp/openbot-release.json
\`\`\`

The manifest includes \`appId\`, \`name\`, \`displayName\` (Devsist), \`brandSlug\` (\`devsist\`), the DevSpace version, the upstream
version, the source commit, image reference, artifact SHA-256 checksums,
capabilities, and the launch contract. \`adminRelease\` contains the \`appId\`,
\`version\`, \`channel\`, and \`notes\` fields used by Admin Releases. Channels are
\`stable\`, \`beta\`, and \`canary\`.

For version numbers, git tags, and GitHub Releases, follow the
[versioning skill](../../.cursor/skills/versioning/SKILL.md). Record each release in
[RELEASE_NOTES.md](RELEASE_NOTES.md). To bring in upstream OpenBot changes, follow the
[sync skill](../../.cursor/skills/sync/SKILL.md).

To update or roll back:

1. Wait until Devsist is idle, or ask the user before interrupting work.
2. Stop the current version and confirm \`running: false\`.
3. Select the new or previous release from Admin Releases and verify its image
   digest or artifact checksum.
4. Start that version with the same data directory and shared workspace, setting
   \`DEVSPACE_EXPECTED_VERSION\` to the selected version.
5. Check \`status.ts --json\`. If the new version fails, repeat these steps with the
   previous version.

The process discovery used by the launcher and status scripts currently relies on
Linux \`/proc\`.

## Verification

\`\`\`sh
bunx biome check src/main/devspace scripts/devspace
bun scripts/type-checker.ts --noEmit -p tsconfig.node.json
bun run test:desktop -- src/main/devspace
bunx electron-vite build
bun scripts/devspace/e2e.ts
\`\`\`

\`src/main/devspace/phase2.test.ts\` covers both modes, workspace access, G3 Code
wake-up and parallel threads, release checks, and graceful shutdown.
\`scripts/devspace/stand-in-g3code.ts\` provides the mock G3 Code MCP server.
