### Fixed

- Gemini chats and routines no longer wait again for a linked server that is asleep. After the first slow start, OpenBot
  leaves the linked server out until it can be reached, and names it in a notice. Before, each new chat waited for it
  again, and a message could run without OpenBot's tools. On a joined server, that server must also be on the new version.
