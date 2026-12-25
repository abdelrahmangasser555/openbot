### Fixed

- A message to a Claude agent is no longer lost when the computer or server that runs OpenBot is very busy. Before,
  Claude dropped the message after 30 seconds, OpenBot showed it as completed, and the agent continued without its
  latest instructions. For a server that you joined, the server must also be on the new version.
- When a Claude Code hook stops a message, the chat now shows it as failed and says what to do, and the next message
  gives the agent its instructions again.
