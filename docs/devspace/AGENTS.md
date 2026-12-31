# DevSpace agent notes

## Branch model

- `main` mirrors upstream. It has no DevSpace commits.
- `devspace` is the DevSpace base. It starts identical to upstream.
- Work on a branch from `devspace`. Open one pull request into `devspace`. Do not
  merge unless the owner asks.

Keep each commit small and named for one change. If two changes depend on each
other, keep them on one branch and commit them in order. Do not split dependent
work across branches that need a merge to run.

## Upstream files this fork touches

| File | Why |
| --- | --- |
| `src/main/application-services.ts` | Five hooks, all no-ops unless `OPENBOT_DEVSPACE=1`: write setup before the first read, merge proxy variables into the provider environment, run first-start setup after agents start, write the ready and idle status file, and stop the launcher HTTP server on teardown. |

All other DevSpace code is in new files:

- `src/main/devspace/`
- `scripts/devspace/`
- `docs/devspace/`
- `.cursor/skills/sync/` and `.cursor/skills/versioning/`, with discovery links in
  `.agents/skills/` (also available through `.claude/skills/`)

Licence files and notices stay as upstream wrote them.

## Branding

The DevSpace assistant app is named **Devsist**. Its user-facing name and brand
slug are defined in src/main/devspace/brand.ts. Keep technical identifiers,
environment variables, and data paths compatible with existing automation.
When updating documentation, use Devsist for the DevSpace app and OpenBot only
for the upstream project or unchanged technical identifiers.

## Take a new upstream version

Follow the [sync skill](../../.cursor/skills/sync/SKILL.md). It updates fork `main`
from upstream, integrates it on a separate branch from `devspace`, and opens a pull
request into `devspace`. Keep all DevSpace-owned files and preserve the five gated
hooks in `src/main/application-services.ts`. If upstream changed
`.github/workflows/`, the owner syncs through the GitHub UI first.

Record notable upstream updates in [RELEASE_NOTES.md](RELEASE_NOTES.md).

## Versions and releases

Follow the [versioning skill](../../.cursor/skills/versioning/SKILL.md). Devsist
versions use `<upstream-semver>-devspace.<N>`.

## Roll back

- To turn DevSpace off, unset `OPENBOT_DEVSPACE`. The app then follows upstream.
- To drop the overlay, revert the DevSpace commits on `devspace`. `main` stays
  untouched.
- To return `devspace` to a known upstream point, reset it to that `main` commit
  only when the owner asks. That deletes DevSpace commits from the branch.

## Checks

With DevSpace off, upstream tests and behaviour stay the same.

With DevSpace on, a fresh start gives one bot, the bot answers through the proxy,
and a tool call reaches the MCP server. A stop and start keeps that data.
`bun run test:desktop -- src/main/devspace/overlay.test.ts` covers the flag-off
path, URL checks, token scope, status, and start or stop.
`bun run test:desktop -- src/main/devspace/launcher.test.ts` covers Dev Box
hand-off, health, CSP, symlink confinement, briefing, and log redaction.
`bun run test:desktop -- src/main/devspace/headless.test.ts` covers the Bun
agent, skill links, and the MCP bridge without Electron.
`bun run devspace:start` must not start Electron.

The first bot uses Claude Sonnet 5.5, because that is the model the bundled Claude
CLI lists. Claude Sonnet 5.6 is kept at create time, then OpenBot switches it after
the second start when the CLI still does not list it.
