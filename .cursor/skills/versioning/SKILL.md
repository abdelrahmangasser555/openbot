---
name: versioning
description: Maintain Devsist DevSpace version numbers, release notes, release manifests, git tags, GitHub Releases, and Admin Releases rollbacks. Use when preparing, publishing, or rolling back a Devsist release, or after syncing with upstream OpenBot.
---

# Devsist versioning and releases

Devsist uses **Upstream-Anchored SemVer**:

```text
<upstream-semver>-devspace.<N>
git tag: v<upstream-semver>-devspace.<N>
example: 0.96.5-devspace.2  ->  v0.96.5-devspace.2
```

## Version rules

1. The upstream version is the `version` field of the root `package.json`, taken
   unchanged from upstream OpenBot. Do not edit it for a DevSpace release, and do not
   run upstream `bun run release:patch`, `release:minor`, or `release:major` for one.
2. `N` is a positive integer starting at `1`, with no leading zeroes.
3. When the upstream version increases (major, minor, or patch), reset `N` to `1`.
   Example: `0.96.5-devspace.2` → `0.96.8-devspace.1`.
4. For a DevSpace-only change, or an upstream sync that keeps the same upstream
   version, increment `N` by one.
   Example: `0.96.5-devspace.2` → `0.96.5-devspace.3`.
5. Allocate one version per release, not per commit. Collect several changes under
   **Unreleased**, then assign the next version when preparing the release. If a
   branch already prepared an unpublished version, reuse that version for further
   changes in the same release.
6. A published version is immutable. Never move or reuse its tag, image tag, or
   artifacts. Ship a fix as a new version.
7. Never lower the upstream version in a normal release. If upstream reports an older
   version, or an upstream version that is itself a prerelease (for example
   `0.97.0-beta.1`), stop and ask the owner how to number it.
8. Check open pull requests and existing tags before choosing a number so two
   branches do not claim the same version.

| Previous Devsist version | Upstream `package.json` | Reason | Next Devsist version |
| --- | --- | --- | --- |
| `0.96.5-devspace.2` | `0.96.5` | DevSpace fix or feature | `0.96.5-devspace.3` |
| `0.96.5-devspace.3` | `0.96.5` | Upstream sync, same upstream version | `0.96.5-devspace.4` |
| `0.96.5-devspace.4` | `0.96.8` | Upstream patch | `0.96.8-devspace.1` |
| `0.96.8-devspace.1` | `0.97.0` | Upstream minor | `0.97.0-devspace.1` |

Under [Semantic Versioning](https://semver.org/), `-devspace.<N>` has the syntax of a
prerelease. In DevSpace it identifies a fork release; the separate release channel
(`stable`, `beta`, or `canary`) says how widely to deploy it. Compare Devsist
versions numerically by upstream major, minor, patch, and then `N`. Do not sort them
as plain text, because `devspace.10` would sort before `devspace.2`. Do not compare a
Devsist release against the upstream OpenBot updater.

### Breaking changes

The upstream project controls the major, minor, and patch numbers. If a DevSpace
change breaks the launch, status, or MCP contract with OS Dev Box:

- Increment `DEVSPACE_CONTRACT_VERSION` in `src/main/devspace/release.ts`.
- Use the next normal Devsist version.
- Mark the change **BREAKING** under DevSpace Changes and describe the required
  coordinated OS Dev Box update in Upgrade/Rollback Notes.

Keep `overlayVersion` as existing informational metadata. It does not replace the
release version. Update it only if the overlay itself needs a separate revision.

## Source of truth

`DEVSPACE_RELEASE` in `src/main/devspace/release.ts` holds the Devsist version.
The status file and the release manifest read it from there.

| Field | Meaning |
| --- | --- |
| `version` | Full Devsist version, for example `0.96.5-devspace.2`. |
| `upstreamVersion` | Must equal root `package.json` `version`. |
| `overlayVersion` | Informational overlay revision. |
| `contractVersion` | Launch and status contract with OS Dev Box. |
| `appId` | Always `openbot`, for compatibility. The display name is Devsist. |

## Release notes

[docs/devspace/RELEASE_NOTES.md](../../../docs/devspace/RELEASE_NOTES.md) follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Newest entries go first.
Keep an **Unreleased** section at the top.

Each release has:

```md
## [0.96.5-devspace.3] - YYYY-MM-DD

- Upstream: OpenBot `0.96.5` (`<upstream commit>`)
- Previous Devsist version: `0.96.5-devspace.2`

### Upstream Highlights

- Notable changes from upstream OpenBot, or "None."

### DevSpace Changes

#### Added
#### Changed
#### Deprecated
#### Removed
#### Fixed
#### Security

### Upgrade/Rollback Notes

- Migration, compatibility, and rollback information.
```

Omit empty DevSpace change groups. Use the publication date in Africa/Cairo.
Write for users and operators, and do not include secrets or private data.

Do not edit a published entry, except to add a correction note. Mark a withdrawn
release by appending `[YANKED]` to its heading and explain why in a new note.

This file is separate from upstream `CHANGELOG.md`. Do not write DevSpace release
history into the upstream changelog.

## Prepare a release

1. Start from the latest `origin/devspace` on a new branch, or use the current sync
   branch. If this release includes upstream changes, complete
   [the sync skill](../sync/SKILL.md) first.
2. Review the changes since the previous Devsist release:
   ```sh
   git fetch origin devspace
   git tag --list 'v*-devspace.*'
   git ls-remote --tags origin '*devspace*'
   git log --oneline origin/devspace -- src/main/devspace scripts/devspace docs/devspace
   ```
   If the previous release has a tag, use `git log --oneline <previous-tag>..HEAD`.
3. Choose the next version with the rules above.
4. Update `version` and `upstreamVersion` in `src/main/devspace/release.ts`.
   Update `capabilities` or `supportedExecutionModes` if they changed.
5. Move the **Unreleased** notes into a new dated release section and leave an empty
   **Unreleased** section.
6. Audit upgrade and data-loss risks with
   [release-upgrade-safety](../../../.agents/skills/release-upgrade-safety/SKILL.md).
   Database migrations in `openbot.db` are irreversible, and OpenBot does not back
   up that database before an upgrade.
7. Run the checks:
   ```sh
   bunx biome check src/main/devspace scripts/devspace
   bun scripts/type-checker.ts --noEmit -p tsconfig.node.json
   env -u OPENBOT_DEVSPACE bun run test:desktop -- src/main/devspace
   bun scripts/devspace/release.ts --channel stable --output /tmp/devsist-release.json
   bunx electron-vite build
   bun scripts/devspace/e2e.ts
   ```
8. Commit the version and notes together and open a pull request into `devspace`.
   Do not merge unless the owner asks.

## Publish

Publish only when the owner asks. Tag the merged commit on `devspace`, not an
unmerged branch commit.

```sh
git fetch origin +refs/heads/devspace:refs/remotes/origin/devspace
git switch devspace
git merge --ff-only origin/devspace
git status --short   # must be clean

VERSION=$(bun -e 'import { DEVSPACE_RELEASE } from "./src/main/devspace/release.ts"; console.log(DEVSPACE_RELEASE.version)')
TAG="v$VERSION"
git tag -a "$TAG" -m "Devsist $VERSION" HEAD
git push origin "refs/tags/$TAG"
```

Push only this tag to `origin`. Do not use `git push --tags` or `--mirror`, and never
push tags to `upstream`.

The upstream workflows `.github/workflows/release.yml` and
`.github/workflows/release-extension.yml` also match tags `v*.*.*`. They require the
tagged commit to be on `main`, and the desktop workflow requires the tag to match
`package.json`. A Devsist tag on `devspace` therefore starts those workflows, and
their validation is expected to fail. That failure does not publish a Devsist
release. Create the Devsist GitHub Release manually as described below. Before
pushing a tag, check whether upstream added other tag-triggered workflows.

### Build and generate the manifest

Build the desktop artifacts and container image from the tagged commit. Tag the
container image with the full Devsist version:
`ghcr.io/abdelrahmangasser555/openbot:<version>`. Prefer the image digest in the
manifest.

Extract this release's notes:

```sh
awk -v v="$VERSION" '
  index($0, "## [" v "]") == 1 { found=1; print; next }
  found && /^## \[/ { exit }
  found { print }
' docs/devspace/RELEASE_NOTES.md > /tmp/devsist-notes.md
```

Generate the manifest from a clean checkout of the tag:

```sh
bun scripts/devspace/release.ts \
  --channel stable \
  --image-digest sha256:<64 hex characters> \
  --artifact /path/to/Devsist.AppImage \
  --notes "<short summary of this release>" \
  --output /tmp/devsist-release.json
```

Omit `--image-digest` or `--artifact` only if that type of build is not part of the
release. Repeat `--artifact` for more files. `--platform` and `--arch` apply to all
artifacts in one invocation and default to the current platform and architecture.
Channels are `stable`, `beta`, and `canary`.

Check the manifest:

- `dirty` is `false`.
- `commit` equals `git rev-parse "$TAG^{commit}"`.
- `version`, `upstreamVersion`, and `adminRelease.version` match the tag and notes.
- `appId` is `openbot` and `displayName` is `Devsist`.
- Every artifact has the expected SHA-256 checksum.

### GitHub Release

```sh
gh release create "$TAG" \
  --repo abdelrahmangasser555/openbot \
  --verify-tag \
  --title "Devsist $VERSION" \
  --notes-file /tmp/devsist-notes.md \
  --latest=false \
  /tmp/devsist-release.json /path/to/Devsist.AppImage
```

Add `--prerelease` for `beta` and `canary` channels. `--latest=false` avoids
presenting a DevSpace fork release as the repository's latest release.

### Admin Releases in OS Dev Box

1. Register the `adminRelease` object from the manifest (`appId`, `version`,
   `channel`, `notes`) in DevSpace Admin Releases. The API is
   `POST /v1/admin/apps/openbot/releases`. Registering a release makes it the current
   release for that channel and stores the previous one.
2. Keep the manifest, image digest, and artifacts available for both the new release
   and the previous release.
3. Update running instances only when Devsist is idle, or after asking the user:
   stop it, confirm `running: false`, verify the image digest or artifact checksum,
   start the selected version with the same data directory and shared workspace, and
   set `DEVSPACE_EXPECTED_VERSION` to the selected version. Check
   `bun scripts/devspace/status.ts --json`.

**Known limitation (checked 2026-12-27):** the DevSpace API on `devspace` `main`,
in `apps/api/src/routes/admin-releases.ts`, accepts only dotted numeric versions
(`^\d+\.\d+\.\d+$`) and rejects `-devspace.<N>`. It also allows each version only once
per app across all channels. Until the DevSpace API accepts the full version,
Admin Releases cannot register these releases. Do not register a shortened upstream
version as a substitute, because it would not match `DEVSPACE_EXPECTED_VERSION`.
The OS Dev Box integration that consumes these manifests is also still pending.
Check the current DevSpace code before each release.

## Roll back

1. Wait until Devsist is idle, or ask the user before interrupting work.
2. Stop Devsist and confirm that it is not running.
3. In Admin Releases, roll back the `openbot` app on the affected channel.
   `POST /v1/admin/apps/openbot/rollback` swaps the current and previous releases.
4. Verify the previous release's image digest or artifact checksum against its saved
   manifest.
5. Start the previous version with the same data directory and shared workspace, and
   set `DEVSPACE_EXPECTED_VERSION` to the previous version.
6. Confirm that `bun scripts/devspace/status.ts --json` reports a healthy instance
   with that version.

If the failed release migrated the database, the previous version may not be able to
read it. Restore the backup taken before the upgrade, following the release notes.

Do not delete or move tags during a rollback. Mark the bad release as yanked in
`docs/devspace/RELEASE_NOTES.md`, and publish any fix under a new, higher version.
To disable the overlay entirely, unset `OPENBOT_DEVSPACE`; the app then follows
upstream OpenBot behavior.
