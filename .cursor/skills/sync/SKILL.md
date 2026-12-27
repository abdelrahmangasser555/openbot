---
name: sync
description: Sync the Devsist fork (abdelrahmangasser555/openbot) with upstream openbot-hub/openbot while preserving all DevSpace changes, and record release notes for notable upstream updates. Use whenever updating the devspace branch from upstream OpenBot.
---

# Sync Devsist with upstream OpenBot

Bring upstream OpenBot into the Devsist fork without losing DevSpace behavior.
The result must have no unresolved conflicts and must pass the checks below.

| Remote | Repository | Purpose |
| --- | --- | --- |
| `origin` | `https://github.com/abdelrahmangasser555/openbot.git` | The fork. Push only here. |
| `upstream` | `https://github.com/openbot-hub/openbot.git` | Upstream OpenBot. Read only. |

Branch flow: **upstream `main` → fork `main` → sync branch from fork `devspace` → pull request into fork `devspace`**.

- Fork `main` mirrors upstream and never contains DevSpace commits.
- Fork `devspace` is the Devsist integration branch. Do not push a sync directly to it.
- Prefer a merge commit. `devspace` is shared, and a merge keeps its published history.
  Rebase only when the owner asks, or when rebasing an unpublished sync branch.
- Open the pull request and leave merging to the owner.

## 1. Prepare and fetch

Start with a clean working tree. If there are uncommitted changes, stop and let the
owner decide what to do with them.

```sh
git status --short
git remote -v
git remote add upstream https://github.com/openbot-hub/openbot.git   # only if upstream is missing
git remote set-url --push upstream DISABLED
```

Fetch the branches and update the remote-tracking refs:

```sh
git fetch origin \
  +refs/heads/main:refs/remotes/origin/main \
  +refs/heads/devspace:refs/remotes/origin/devspace
git fetch --no-tags upstream +refs/heads/main:refs/remotes/upstream/main
```

Record the commits before changing anything:

```sh
PRE_SYNC=$(git rev-parse origin/devspace)
OLD_BASE=$(git merge-base origin/devspace upstream/main)
NEW_BASE=$(git rev-parse upstream/main)
echo "pre-sync=$PRE_SYNC old=$OLD_BASE new=$NEW_BASE"
git log --oneline "$OLD_BASE..$NEW_BASE"
git diff --stat "$OLD_BASE" "$NEW_BASE"
```

If `OLD_BASE` equals `NEW_BASE`, there is nothing to sync. Stop.
Check that fork `main` can fast-forward:

```sh
git merge-base --is-ancestor origin/main upstream/main && echo "fork main can fast-forward"
```

If this check fails, stop: fork `main` has diverged. Do not force-push it.

## 2. Check GitHub workflow changes before pushing

```sh
git diff --name-status "$OLD_BASE" "$NEW_BASE" -- .github/workflows/
```

GitHub rejects a push that creates or updates files under `.github/workflows/` when
the OAuth token does not have the `workflow` scope. The error looks like:

```text
refusing to allow an OAuth App to create or update workflow .github/workflows/ci.yml without workflow scope
```

If the diff above lists any workflow file:

1. Do **not** push upstream commits from the local clone. Ask the owner to open
   [abdelrahmangasser555/openbot](https://github.com/abdelrahmangasser555/openbot),
   select the **main** branch, and use **Sync fork → Update branch**.
   The owner must not choose **Discard commits** on `devspace`; that would remove
   the DevSpace work.
2. Wait until the owner confirms, then fetch again:
   ```sh
   git fetch origin \
     +refs/heads/main:refs/remotes/origin/main \
     +refs/heads/devspace:refs/remotes/origin/devspace
   git merge-base --is-ancestor "$NEW_BASE" origin/main && echo "fork main contains upstream"
   ```
3. Create the sync branch from the fetched `origin/devspace` and integrate the
   fetched upstream commit (step 4). If a sync branch already exists locally, fetch
   first, then rebase that unpublished sync branch onto the fetched upstream commit
   with the rebase command in step 4, or merge the fetched commit into it.
4. If pushing the sync branch is still rejected for the same reason, stop and keep
   the local work. The owner can integrate the changes on GitHub itself: create the
   sync branch from `devspace` in the GitHub UI, open a pull request on the fork
   with base set to that sync branch and compare set to `main`, and merge it there.
   Then fetch that branch, resolve any remaining work, and open the final pull
   request from the sync branch into `devspace`. Alternatively, the owner may grant
   their own GitHub CLI the scope with `gh auth refresh -h github.com -s workflow`.

Never drop, revert, or edit upstream workflow files to get around this error.
If a push fails with this error unexpectedly, follow the same procedure.

## 3. Update fork `main`

If no workflow files changed, fast-forward fork `main`:

```sh
git push origin "$NEW_BASE:refs/heads/main"
git fetch origin +refs/heads/main:refs/remotes/origin/main
```

This push is a normal fast-forward. Never add `--force`.
If workflow files changed, use the GitHub UI procedure in step 2 instead.

## 4. Create the sync branch and integrate upstream

```sh
SYNC_BRANCH="sync/devspace-$(date +%F)-$(git rev-parse --short "$NEW_BASE")"
git switch --no-track -c "$SYNC_BRANCH" origin/devspace
git merge --no-ff --no-commit "$NEW_BASE"
```

Use the pinned `$NEW_BASE` so the reviewed commits and the integrated commits are
the same. If `origin/devspace` changed after step 1, update `PRE_SYNC` and
`OLD_BASE` before integrating.

Resolve conflicts with the rules below, then commit the merge:

```sh
git commit -m "Sync Devsist with upstream OpenBot $(git rev-parse --short "$NEW_BASE")"
```

If the owner asks for a rebase:

```sh
git rebase --onto "$NEW_BASE" "$OLD_BASE" "$SYNC_BRANCH"
# resolve conflicts, git add <files>, then:
git rebase --continue
```

Do not force-push a rebased branch that others use. If the sync must be abandoned,
run `git merge --abort` or `git rebase --abort` before resolving further.

## 5. Conflict resolution rules

DevSpace behavior takes priority. Take all upstream changes that do not conflict
with it.

During a **merge**, `--ours` is the Devsist branch and `--theirs` is upstream.
During a **rebase**, these are reversed: `--ours` is the new upstream base and
`--theirs` is the DevSpace commit being replayed. Restoring from `$PRE_SYNC`
avoids this confusion.

```sh
git diff --name-only --diff-filter=U
```

### Always keep ours: DevSpace-owned files

- `src/main/devspace/**`: the whole overlay. This includes `brand.ts` and
  `branding.ts` (the user-facing name **Devsist**), `g3code.ts`, `bridge.ts`,
  `mcp.ts`, and `workspace.ts` (G3 Code MCP harness and shared workspace tools),
  `config.ts`, `provider-environment.ts`, and `personal-home.ts` (remote pooled
  and local personal runtimes), `release.ts` (release metadata), and setup,
  instance, and status handling.
- `scripts/devspace/**`: launcher, status, stop, release manifest generator, and
  end-to-end checks.
- `docs/devspace/**`, including `RELEASE_NOTES.md`.
- `.cursor/skills/sync/**`, `.cursor/skills/versioning/**`, and their discovery
  links `.agents/skills/sync` and `.agents/skills/versioning`.
- DevSpace tests: `src/main/devspace/brand.test.ts`,
  `src/main/devspace/overlay.test.ts`, `src/main/devspace/phase2.test.ts`, and any
  later DevSpace tests.
- DevSpace changelog fragments in `changelog.d/` that upstream has not consumed.

For a conflict in one of these files:

```sh
git checkout "$PRE_SYNC" -- path/to/devspace-file
```

If upstream adds a different file at the same path, keep the DevSpace file and ask
the owner how to handle the upstream file. Do not silently discard either one.

"Keep ours" preserves DevSpace behavior. If upstream renamed or changed an API,
module path, or Electron behavior that a DevSpace file uses, adapt only the
DevSpace call sites needed to compile and run. Keep the same user-visible behavior,
and do not weaken or delete DevSpace tests to make the sync pass.

### Merge carefully: `src/main/application-services.ts`

This is the only upstream source file that the DevSpace overlay modifies. Take all
upstream changes to this file and reapply every DevSpace hook exactly once.
Never resolve this file by taking the whole upstream version or the whole DevSpace
version.

All hooks are gated on `OPENBOT_DEVSPACE=1`. `devSpaceEnabled()` in
`src/main/devspace/enabled.ts` returns true only for that exact value. With the
flag unset, the app must behave like upstream OpenBot.

Preserve these parts inside `createApplicationServices`, plus the imports and
teardown entry:

1. **Imports.** Keep the import from `./devspace`:
   ```ts
   import {
     applyDevSpaceSetup,
     devSpaceEnabled,
     mergeDevSpaceProviderEnvironment,
     prepareDevSpaceFirstStart,
     readVisibleAgentCount,
     startDevSpaceStatus,
   } from "./devspace";
   ```
2. **Teardown order.** Keep `devSpaceStatus: 15.6` in `TEARDOWN_ORDER`, after
   `developmentActivity` and before `serverMemory`. Teardown runs in ascending
   order, so the status file stops before later services and the database close.
3. **Before the first read of setup.** Immediately after
   `const setupFile = join(app.getPath("userData"), SETUP_FILE);`:
   ```ts
   if (devSpaceEnabled()) await prepareDevSpaceFirstStart(setupFile);
   ```
   This checks `DEVSPACE_EXPECTED_VERSION`, installs Devsist branding, prepares the
   personal-subscription home, and writes first-start setup. It must run before
   upstream reads the setup file.
4. **Provider environment.** Wrap the upstream provider environment:
   ```ts
   providerEnvironment: (provider) =>
     mergeDevSpaceProviderEnvironment(provider, providerEnvironmentSetting.resolve(provider)),
   ```
   `mergeDevSpaceProviderEnvironment` returns the stored environment unchanged when
   DevSpace is off. When on, it routes remote mode through the DevSpace AI proxy or
   applies local personal-subscription settings. If upstream changes how it resolves
   the provider environment, keep the new upstream expression as the second argument.
5. **After agents start.** In the agent initialization effect, after
   `openbotMcp.start()`, the routine and workflow sweeps, and
   `routineResultRuntime.recover()`:
   ```ts
   if (devSpaceEnabled())
     yield* applyDevSpaceSetup({
       service,
       userDataPath: app.getPath("userData"),
       logger,
     });
   ```
6. **Ready and idle status.** After the development activity teardown registration
   and before `if (hostedServer)`:
   ```ts
   if (devSpaceEnabled()) {
     const stopDevSpaceStatus = startDevSpaceStatus({
       userDataPath: app.getPath("userData"),
       ready: () => agentInitialization.succeeded,
       inUse: () => service.hasActiveWork().length > 0,
       agentCount: () => readVisibleAgentCount(service.listAgents()),
       nextRoutineDueAt: () => service.nextRoutineDueAt(),
       onError: (error) => logger.warn("DevSpace could not write the status file.", toLogValue(error)),
     });
     teardown.push(TEARDOWN_ORDER.devSpaceStatus, "the DevSpace status file", stopDevSpaceStatus);
   }
   ```

If upstream moved or split `application-services.ts`, find the new location of each
lifecycle point and put the corresponding hook there. Update this skill and
`docs/devspace/AGENTS.md` if the location changes. The pre-sync diff is the
authoritative reference:

```sh
git diff "$OLD_BASE" "$PRE_SYNC" -- src/main/application-services.ts
```

### Everything else: take upstream

- Accept upstream changes to all other files, including `package.json`,
  `bun.lock`, `.github/workflows/`, `CHANGELOG.md`, and the root `AGENTS.md`.
- Keep `LICENSE`, `NOTICE`, and other license notices exactly as upstream wrote them.
- Do not rename upstream source text to Devsist. Branding happens at runtime through
  `src/main/devspace/brand.ts`. Keep technical identifiers such as `openbot`,
  `OPENBOT_DEVSPACE`, and existing data paths.
- If upstream consumed a DevSpace `changelog.d/` fragment into `CHANGELOG.md`,
  accept that upstream change. Do not recreate the consumed fragment.
- If upstream now provides a feature equivalent to part of the overlay, still keep
  the DevSpace implementation unless the owner agrees to remove it.

## 6. Audit the result

A clean automatic merge can still drop a hook if upstream moved code. Always audit:

```sh
git diff --check "$NEW_BASE" HEAD
git diff --name-status "$NEW_BASE" HEAD
git diff "$NEW_BASE" HEAD -- src/main/application-services.ts
rg -n 'devspace|DevSpace' src/main/application-services.ts
git grep -n -E '^(<<<<<<< |=======$|>>>>>>> )' -- src/main/devspace scripts/devspace docs/devspace src/main/application-services.ts .cursor/skills || true
```

Confirm that:

- The only modified upstream file is `src/main/application-services.ts`, unless a
  previously approved DevSpace change touched another file.
- All four hooks, the imports, and `devSpaceStatus` exist once each.
- Every DevSpace-owned file from before the sync still exists.
- No conflict markers remain.

## 7. Write release notes for notable upstream updates

On **every** sync, inspect all upstream commits between the old and new bases:

```sh
git log --oneline "$OLD_BASE..$NEW_BASE"
git show "$OLD_BASE:package.json" | bun -e 'console.log(JSON.parse(await Bun.stdin.text()).version)'
git show "$NEW_BASE:package.json" | bun -e 'console.log(JSON.parse(await Bun.stdin.text()).version)'
git diff --stat "$OLD_BASE" "$NEW_BASE" -- CHANGELOG.md changelog.d
git diff "$OLD_BASE" "$NEW_BASE" -- CHANGELOG.md > /tmp/devsist-upstream-changelog.diff
git diff --name-only "$OLD_BASE" "$NEW_BASE" -- src/backend .github/workflows package.json bun.lock
```

Also read the upstream GitHub releases published in that range:

```sh
gh release list --repo openbot-hub/openbot --limit 10
```

A major or notable update is any of the following:

- An upstream major, minor, or patch version change.
- A new user-facing feature, a removed feature, or a significant interface change.
- A security fix.
- A breaking change, a database migration, or a change to stored user data.
- A change that affects Devsist: startup, providers, MCP, workspaces, branding,
  launch or status contracts, or release packaging.

If there is at least one such update, add an entry under **Unreleased** in
[docs/devspace/RELEASE_NOTES.md](../../../docs/devspace/RELEASE_NOTES.md), using the
structure defined there. Summarize what is new for Devsist users in plain language;
do not paste the raw commit list. Record the old and new upstream commits and
versions, any DevSpace adaptations, and upgrade or rollback risks.

If the sync contains only minor internal changes, do not create a highlights entry.
Record the sync briefly in the pull request description instead.

Then follow [the versioning skill](../versioning/SKILL.md). If the upstream version
in `package.json` changed, update `DEVSPACE_RELEASE` in the same sync pull request,
because `scripts/devspace/release.ts` and the release test fail when the versions
differ. If the upstream version did not change but the synced build will be released,
increment the DevSpace counter.

## 8. Verify

```sh
bun install --frozen-lockfile
bunx biome check src/main/devspace scripts/devspace src/main/application-services.ts
bun scripts/type-checker.ts --noEmit -p tsconfig.node.json
env -u OPENBOT_DEVSPACE bun run test:desktop -- src/main/devspace
bun scripts/devspace/release.ts --channel stable --output /tmp/devsist-release.json
bunx electron-vite build
bun scripts/devspace/e2e.ts
```

- The DevSpace tests cover the flag-off path, Devsist branding, both execution modes,
  workspace access, G3 Code wake-up and parallel threads, release checks, and
  graceful shutdown.
- `scripts/devspace/e2e.ts` launches the built app with stand-in services. It needs
  a Linux display. Confirm that Devsist creates one Assistant, talks through the
  proxy, calls MCP, and keeps its data after a restart.
- If upstream changed startup, providers, or the files used by the hooks, also run
  the relevant upstream tests with `OPENBOT_DEVSPACE` unset.
- Check that the generated manifest has `displayName` **Devsist**, `appId`
  `openbot`, and the expected `version` and `upstreamVersion`.

Fix failures before opening the pull request. Report any check that could not run.

## 9. Open the pull request

```sh
git push -u origin "$SYNC_BRANCH"
gh pr create --repo abdelrahmangasser555/openbot --base devspace --head "$SYNC_BRANCH" \
  --title "Sync Devsist with upstream OpenBot" --body-file /tmp/devsist-sync-pr.md
```

Include the old and new upstream commits, conflicts and their resolutions, release
notes, the new version, and verification results in the pull request. Do not merge
unless the owner asks.
