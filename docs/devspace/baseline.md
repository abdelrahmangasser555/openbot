# Linux baseline of the untouched app

This records the first start of OpenBot 0.96.5 on Linux, before any DevSpace change.
The machine is the Cloud Agent VM. Node is 24.24.0. Bun is 1.4.2.

## Build and tests

| Check | Result |
| --- | --- |
| `bun install --frozen-lockfile` | 1676 packages |
| `bun run build` | exit 0 |
| `bun run test:desktop` | 144 files, 1899 tests, 391 s |
| `bun run test:api` | 64 files, 159 tests, 55 s |
| `bun run dev` | the window opened |

`bun run dev:wait` timed out with "app has no usable window" after 110 s. The Electron
window and the Chrome DevTools pages were up. GPU init failed, then SwiftShader started.
DBus and the keyring were missing, so secrets used the key file.

## Memory

The seeded development profile had four agents and channels. The composer stayed disabled
because no provider CLI was downloaded.

| Sample | RSS | PSS |
| --- | --- | --- |
| Dev stack, including the electron-vite watcher | 3005 MB | 2487 MB |
| Electron processes only, seeded showcase, idle | 1629 MB | 1168 MB |

The watcher alone used about 1317 MB RSS. Capacity planning should use a packaged or
preview start, not `bun run dev`.

A working-bot figure for the untouched app was not taken: the seeded Chief agent uses
OpenCode, and that CLI was not downloaded.

## What a fresh profile does

A new profile has no agent. The workflow builder is hidden and created later. Setup is
not complete until the user finishes onboarding. MCP servers come from the database.
Claude and Codex read gateway variables from the provider environment store, not from
the process environment.
