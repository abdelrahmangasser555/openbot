### Fixed

- OpenCode agents work again after OpenCode loses access to its own saved chats. Before, each message to every OpenCode
  agent failed with database text in the chat until you restarted OpenBot. Now the chat shows a plain message, OpenBot
  starts OpenCode again by itself, and the next message works.
