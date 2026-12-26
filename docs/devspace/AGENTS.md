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
| `src/main/application-services.ts` | Four hooks, all no-ops unless `OPENBOT_DEVSPACE=1`: write setup before the first read, merge proxy variables into the provider environment, run first-start setup after agents start, write the ready and idle status file. |

All other DevSpace code is in new files:

- `src/main/devspace/`
- `scripts/devspace/`
- `docs/devspace/`

Licence files and notices stay as upstream wrote them.

## Branding

The DevSpace assistant app is named **Devsist**. Its user-facing name and brand
slug are defined in src/main/devspace/brand.ts. Keep technical identifiers,
environment variables, and data paths compatible with existing automation.
When updating documentation, use Devsist for the DevSpace app and OpenBot only
for the upstream project or unchanged technical identifiers.

## Take a new upstream version

1. Check out `main` and fast-forward it to the new upstream `main`. Do not add
   DevSpace commits on `main`.
2. Check out `devspace` and merge or rebase `main` into it.
3. If `src/main/application-services.ts` moved, put the four hooks back at the
   same jobs: setup file, provider environment, after agent start, status file.
4. Run the upstream tests with DevSpace off.
5. Run `bun scripts/devspace/e2e.ts` with DevSpace on.

Prefer a merge of `main` into `devspace` when the history must stay easy to
follow. Rebase only when the owner asks.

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

The first bot uses Claude Sonnet 5.5, because that is the model the bundled Claude
CLI lists. Claude Sonnet 5.6 is kept at create time, then OpenBot switches it after
the second start when the CLI still does not list it.
