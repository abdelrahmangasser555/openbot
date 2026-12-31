### Added

- Accept a one-time Dev Box hand-off ticket from the Authorization header or a
  mode 0600 token file, consume it, and serve health, Chat: brain-today, and
  the morning briefing in a native Devsist window.
- Accept `POST /devspace/bootstrap` with a single-use origin-bound code, set an
  httpOnly SameSite=Strict session cookie, and redirect to the app.
- Keep `bun run devspace:start` in the foreground when Dev Box spawns Devsist,
  bind `PORT`, and start the Electron agent from that one command.
