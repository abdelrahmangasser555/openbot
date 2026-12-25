### Fixed

- When several routines are due at the same minute, or several Claude agents start at the same time,
  OpenBot now starts them one after the other and does other work between two starts. Before, it
  started all of them in one go, and the app and the server did not answer until the last one had
  started. On a joined server, that server must also be on the new version.
- OpenBot no longer reads each finished channel task again when an agent's turn ends. Before, with
  thousands of finished tasks, this could stop the app for a second or more. On a joined server, that
  server must also be on the new version.
