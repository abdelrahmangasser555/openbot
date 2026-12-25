### Fixed

- Stop a ChatGPT agent also when the chat has lost track of its current work. Before, Stop showed
  "Could not stop the agent", the agent kept working, and new messages waited until OpenBot
  restarted. Update the server too, when your agent runs on a joined server.
