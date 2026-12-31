### Added

- Accept a one-time Dev Box hand-off ticket from the Authorization header or a
  mode 0600 token file, consume it, and serve health, Chat: brain-today, and
  the morning briefing in a native Devsist window.
- Accept `POST /devspace/bootstrap` with a single-use origin-bound code, set an
  httpOnly SameSite=Strict session cookie, and redirect to the app.
- Run `bun run devspace:start` as one Bun process: HTTP, the Assistant, skills,
  brain links, and the MCP bridge. Do not start Electron at idle.
