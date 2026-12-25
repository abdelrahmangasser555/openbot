### Fixed

- A server on this computer with a very large database now finishes its start, also after an update. Before, OpenBot
  stopped the server after 90 seconds while it still loaded its data, and started it again in a loop, so its chats could
  not open. OpenBot now waits while the server works, and shows "Starting" with the name of the server.
