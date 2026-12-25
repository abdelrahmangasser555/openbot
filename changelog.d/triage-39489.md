### Fixed

- An agent now knows that a post in Slack, Discord, Telegram or WhatsApp cannot alert a full channel, a role or a group,
  for example with `@here`. It can tell you so, and offer to mention specific people. Before, an agent could say that it
  alerted a Slack channel when nobody got an alert. For a server that you joined, the server must also be on the new
  version.
