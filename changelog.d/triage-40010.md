### Fixed

- GPT live voice now starts when your Codex settings send model requests to a local gateway with `openai_base_url` and
  you are signed in to Codex with ChatGPT. The voice call goes directly to ChatGPT, and your chats continue to use the
  gateway. Before, the call could fail or stop after it started. For an agent on a server, the server must also be on
  the new version.
