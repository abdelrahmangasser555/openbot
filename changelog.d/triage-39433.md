### Fixed

- End a ChatGPT turn that sends nothing for 15 minutes also when Codex never reports its start.
  Before, the agent could show "working" for hours and its queued messages waited until you clicked
  Stop. Now OpenBot ends the turn, shows the reason in the chat, and starts the next message.
