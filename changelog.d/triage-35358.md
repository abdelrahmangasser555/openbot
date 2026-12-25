### Fixed

- When an agent's last turn failed at a usage limit and you move the agent to another model, the sad
  face on its picture now goes away. Before, the agent kept the face until it started a new turn in
  its chat, even when it was ready on the new model. The error stays in the chat, and you can still
  retry it. Update the server too, when your agents run on a joined server.
