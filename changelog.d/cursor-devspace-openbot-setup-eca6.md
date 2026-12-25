### Added

- Add an optional DevSpace setup. When it is on, the first start creates one bot,
  loads MCP servers from a config file or a gateway, and sends Claude and Codex
  through the DevSpace proxy. When it is off, OpenBot behaves as before.
- Keep one DevSpace instance per data directory, and report not ready after a
  stop. Attach the DevSpace token only to the gateway or to an internal MCP
  server.
