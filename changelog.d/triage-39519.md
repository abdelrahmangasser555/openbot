### Fixed

- When an agent sends a message to a busy teammate whose provider cannot take messages during a turn, OpenBot now tells
  the agent that the message is saved and starts by itself. Before, the agent could think that the message was not
  delivered and send it again. The agent also learns when the teammate waits for your approval or answer, so it can tell
  you. On a server, the server must also be on the new version.
