# DevSpace setup

## Application name

With DevSpace enabled, the assistant app is named **Devsist**. To change its
user-facing name, edit `DEVSPACE_ASSISTANT_APP_NAME` in
[src/main/devspace/brand.ts](../../src/main/devspace/brand.ts) and rebuild. The
same file defines `DEVSPACE_ASSISTANT_APP_SLUG`, currently `devsist`. The overlay
applies this name to window titles, interface labels, native menus, tray labels,
dialogs, status metadata, and release manifests. The default bot remains named
Assistant.

Environment variables, including `OPENBOT_DEVSPACE=1`, the `appId` `openbot`,
repository and image names, data directories, and launch scripts are unchanged.
Chat messages, code, editable content, and upstream license notices keep their
original text. Without DevSpace, the app keeps its upstream name.

For pooled remote and personal local execution, the G3 Code MCP harness, and
the OS Dev Box launch and release contract, see [modes and releases](modes-and-releases.md).

DevSpace is off unless `OPENBOT_DEVSPACE=1`. Without that flag, the app behaves as
upstream OpenBot.

## Sync and releases

- [Sync with upstream OpenBot](../../.cursor/skills/sync/SKILL.md)
- [Version and release Devsist](../../.cursor/skills/versioning/SKILL.md)
- [Devsist release notes](RELEASE_NOTES.md)

## Start

Keep all data in one directory:

```sh
export OPENBOT_DEVSPACE_DATA=/data
export OPENBOT_DEVSPACE_TOKEN=...
export OPENBOT_DEVSPACE_PROXY_BASE=https://proxy.example
export OPENBOT_DEVSPACE_MCP_GATEWAY=https://mcp.example/mcp
bun scripts/devspace/start.ts
```

`HOME` is the data directory. Electron user data is `$HOME/.config/OpenBot`. Agent
workspaces are `$HOME/OpenBot/Agents`. `--user-data-dir` alone does not move the
agent tree.

The start script uses the unpackaged preview build. That build can sign in through
the local account API at `http://127.0.0.1:3100` when `OPENBOT_DEV_REMOTE_ROLE=host`.
A packaged Linux build still uses the normal Devsist account sign-in.

MCP servers can also come from a generated file:

```sh
export OPENBOT_DEVSPACE_MCP_CONFIG=/data/mcp.json
```

The file is a list of servers, or `{ "servers": [ ... ] }`. The DevSpace token is
added only to the gateway origin, or to an HTTP server marked `"internal": true`.
A third-party HTTP MCP URL does not get the token.

## Proxy

Claude uses `ANTHROPIC_BASE_URL={base}/anthropic` and `ANTHROPIC_AUTH_TOKEN`.
Codex uses `OPENAI_BASE_URL={base}/codex/v1` and `OPENAI_API_KEY`.
The token is the DevSpace token. Real provider credentials stay outside the pod.
`OPENBOT_DEVSPACE_PROXY_BASE` and `OPENBOT_DEVSPACE_MCP_GATEWAY` must be
`http://` or `https://` URLs. A bad value stops startup.

The proxy must accept:

- `POST {base}/anthropic/v1/messages`
- `POST {base}/codex/v1/responses`
- `429` with `allowance_exhausted` when the allowance is used up

## First start

The first start writes setup as complete and creates one bot named Assistant, on
Claude Sonnet 5.5. That model is the one the bundled Claude CLI lists. A marker
file `devspace-setup-v1.json` stops a second create after a restart. MCP servers
from the config or the gateway are saved by name.

## Ready, idle, stop

```sh
bun scripts/devspace/status.ts --ready
bun scripts/devspace/status.ts --idle
bun scripts/devspace/stop.ts
```

The status file is `devspace-status-v1.json` in the user data directory, or
`OPENBOT_DEVSPACE_STATUS_FILE`. `ready` is true after agent start and DevSpace
setup. `idle` is true when ready and no agent work is running. The file also
records `running`, the owning `pid`, and `updatedAt`. `status.ts --ready` exits
non-zero when that process is gone, does not belong to this data directory, or
the timestamp is stale.

A second `start.ts` for the same data directory refuses and leaves `openbot.pid`
unchanged. `stop.ts` kills a PID only when it belongs to this data directory, and
falls back to the process whose `--user-data-dir` matches.

Stop sends one `SIGTERM` to the main Devsist process. On a clean stop, Devsist atomically writes
`ready: false`, `running: false`, `pid: null`, and `updatedAt: null`, and records
the shutdown time in `stoppedAt`. `nextRoutineDueAt` is preserved so the next
wake-up can still be scheduled. If the process has already exited, `stop.ts`
clears a stale status file.

## Routines

Routines run only while the process is up. A later wake-up needs:

- the same data directory
- a start before `nextRoutineDueAt` in the status file
- the routine `missedPolicy`: `run-once` runs one catch-up, `skip` drops the missed
  runs

Opening the pod by itself when a routine is due is outside this change.

## Checks

With `OPENBOT_DEVSPACE` unset, a fresh preview profile created no agent, wrote no
setup file, and wrote no DevSpace marker or status file. Desktop tests passed:
144 files, 1899 tests. API tests passed: 64 files, 159 tests.

With DevSpace on, `bun scripts/devspace/e2e.ts` created one Assistant bot, sent a
Claude turn through the stand-in proxy, called the harness `echo` tool, and kept
the same bot after a stop and start.

## Memory with one bot

Unpackaged preview, development host sign-in, Electron processes only:

| Sample | RSS | PSS |
| --- | --- | --- |
| Idle, ready | 1799 MB | 1052 MB |
| After one Claude turn | 2025 MB | 1225 MB |

## Dev Box launcher HTTP

OS Dev Box opens Devsist in its own native window (a Tauri `WebviewWindow`, or a
browser window in web mode). The window loads the local Devsist origin. The
address must not contain a token.

The launcher spawn command is `bun run devspace:start` (`bun scripts/devspace/start.ts`).
It stays in the foreground as one Bun process: it binds `PORT` (default 3198),
writes `devsist ready port=… origin=… runtime=bun`, starts the headless
Assistant, skills, brain links, and MCP bridge, and exits only on `SIGTERM`.
It does not start Electron. Pass `PORT`, `DEVSPACE_TOKEN_FILE` (mode 0600),
workspace, skills, brain, and MCP values from the Dev Box launcher.

Electron in the overlay is the Chromium UI, renderer IPC, and in-process
browser automation (`BrowserWindow`, `WebContents`, CDP). DevSpace mode does
not load those at idle. Browser tooling starts only if a later task needs it.

Hand-off is one of:

- a one-time `dsh_` ticket in the `Authorization` header or in `DEVSPACE_TOKEN_FILE`
  at process start
- `POST /devspace/bootstrap` with JSON `{ "code": "dsh_…" }` or form `code=`. The
  code is single-use, origin-bound, and valid for at most 60 seconds. The
  response sets an `httpOnly` `SameSite=Strict` `DevsistSession` cookie and
  redirects to `/`.

The ticket must not appear in a query string. Devsist consumes it at DevSpace
`POST /internal/launcher/handoff/consume`, then answers `GET /health` when it can
serve. `POST /open` with `{ "kind": "chat", "chatId": "brain-today" }` opens the
morning briefing. CSP `frame-ancestors` still lists only Dev Box origins from
`DEVSPACE_FRAME_ANCESTORS`, `DEVELOPER_ORIGIN`, and `ADMIN_ORIGIN`. The native
window does not need to be framed.

HTTP-only window origin (no Electron):

```sh
export OPENBOT_DEVSPACE=1
export DEVSPACE_LAUNCHER=1
export DEVSPACE_APP_ID=openbot
export DEVSPACE_TOKEN_FILE=/run/devspace/openbot.token
export DEVSPACE_AI_PROXY_URL=https://proxy.example
export DEVSPACE_WORKSPACES_DIR=/workspaces
export DEVSPACE_SKILLS_DIR=/workspaces/.devspace/skills
export DEVSPACE_BRAIN_DIR=/workspaces/.devspace/brain
export MCP_GATEWAY_URL=http://127.0.0.1:3200/mcp
export PORT=3198
bun run devspace:serve
```

Playwright check: `bun scripts/devspace/launcher-ui-e2e.ts`. Screenshots are in
[docs/devspace/screenshots/](screenshots/).

Measured on this machine (`bun scripts/devspace/launcher-ui-e2e.ts`):

| Sample | Before (Electron child) | After (Bun only) |
| --- | --- | --- |
| HTTP `devspace:serve` cold start to `GET /health` 200 | 57–58 ms | 58 ms |
| HTTP idle RSS | 41.3 MB | 41.3 MB |
| `devspace:start` cold start to `GET /health` 200 | 215 ms | 107 ms |
| `devspace:start` idle RSS (process tree) | 1773 MB | 63.4 MB |

HTTP `devspace:serve` stays a Node launcher without the agent (about 40 MB).
The Electron preview idle RSS in [Memory with one bot](#memory-with-one-bot)
applies only if someone still starts the overlay desktop app.

## Local stand-ins

```sh
bun scripts/devspace/stand-in-proxy.ts
bun scripts/devspace/stand-in-mcp.ts
bun scripts/devspace/e2e.ts
```
