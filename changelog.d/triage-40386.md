### Fixed

- When an agent reads a JSON value from a shared table, it now gets the real value of a field with the name `key`, such as a record ID. Before, the agent got `[redacted]`, and it could save that text over the real ID. Saved secrets and known key formats stay hidden. A joined server must also be on the new version.
