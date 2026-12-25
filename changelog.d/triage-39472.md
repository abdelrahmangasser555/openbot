### Fixed

- When Google disables your Google account for Gemini, the agent moves to the next backup model that is not on
  that account. The chat says that Google disabled the account and shows the link to ask Google to enable it
  again. Before, the agent stayed on the disabled account, and each message ended with Google's raw text.
  Update the server too, when your agent runs on a joined server.
