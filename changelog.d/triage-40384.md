### Fixed

- When you ask in the app to open a site in your own Chrome, the agent now tells you to open the OpenBot side panel in
  Chrome, where you approve the site. If nobody answers in time, the agent gives the same steps. Before, it asked you to
  look for a prompt in Chrome that was not there. Update the server too, when your agent runs on a joined server.
- The agent now gets your answer when you open the side panel in Chrome while a request waits. Before, the agent waited
  two minutes and then said that the extension did not answer. This needs the next version of the Chrome extension.
