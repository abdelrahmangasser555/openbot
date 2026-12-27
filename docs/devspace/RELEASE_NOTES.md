# Devsist release notes

All notable changes to **Devsist**, the DevSpace assistant app, are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions follow Upstream-Anchored SemVer, as described in the
[versioning skill](../../.cursor/skills/versioning/SKILL.md).
Upstream changes are brought in with the [sync skill](../../.cursor/skills/sync/SKILL.md).

## [Unreleased]

### Upstream Highlights

- None.

### DevSpace Changes

#### Added

- Add the `sync` and `versioning` skills and this release notes file.

### Upgrade/Rollback Notes

- Documentation only. The application version remains `0.96.5-devspace.2`.

## [0.96.5-devspace.2] - 2026-12-27

- Upstream: OpenBot `0.96.5` (`ba20be447c266d91ad74874a83fd5fb17e62356b`)
- Previous Devsist version: the initial overlay from
  [PR #1](https://github.com/abdelrahmangasser555/openbot/pull/1), which did not define
  a separate DevSpace release version.
- Changes: [PR #1](https://github.com/abdelrahmangasser555/openbot/pull/1) and
  [PR #2](https://github.com/abdelrahmangasser555/openbot/pull/2).
- This entry records the version currently in
  [`src/main/devspace/release.ts`](../../src/main/devspace/release.ts).
  No Devsist git tag or GitHub Release had been published for it when this file was created.

### Upstream Highlights

- Based on OpenBot `0.96.5`. This is the initial DevSpace baseline; no later upstream
  changes are included.

### DevSpace Changes

#### Added

- Add an optional DevSpace mode, enabled with `OPENBOT_DEVSPACE=1`. The first start
  creates one Assistant bot and loads configured MCP servers.
- Add remote mode for the pooled DevSpace subscription, which routes Claude and Codex
  through the DevSpace AI proxy.
- Add local mode for the user's personal Claude or Codex subscription.
- Add tools to list, read, write, and edit files in the shared workspace.
- Add the G3 Code MCP harness, which wakes G3 Code and creates single or parallel
  threads in separate git worktrees.
- Add launch, health, and status reporting for OS Dev Box, and a release manifest for
  Admin Releases with image and artifact checksums.
- Keep one Devsist instance per data directory.

#### Changed

- Name the DevSpace assistant app **Devsist**. Technical identifiers, environment
  variables, and data paths remain compatible.

#### Fixed

- Clear the running status after a clean stop.
- Send the DevSpace token only to the MCP gateway or to an internal MCP server.

### Upgrade/Rollback Notes

- Launch with `OPENBOT_DEVSPACE=1` and set `DEVSPACE_EXPECTED_VERSION=0.96.5-devspace.2`
  to pin this version. The launch contract version is `1`.
- Keep the existing data directory and shared workspace when updating. Back up the
  data directory before upgrading, because OpenBot database migrations are irreversible.
- Switching the same data directory from local mode to remote mode removes the links
  to the user's personal Claude and Codex configuration.
- There is no earlier versioned Devsist release to roll back to. To disable DevSpace,
  stop Devsist and start the app with `OPENBOT_DEVSPACE` unset.
