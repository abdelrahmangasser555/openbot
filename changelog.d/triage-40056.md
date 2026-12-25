### Fixed

- An agent that you put on an added account with an API key now stays on that account when Pool accounts is on. Before,
  the agent moved to an account of the pool at its next message, with no notice. At a usage limit, the agent now uses
  its backup models or shows the limit in the chat, and does not move to the pool. An agent that already moved stays
  where it is: choose the API key account for it again. For a server that you joined, the server must also be on the
  new version.
- On a shared server, a member who can use only agents on an API key account no longer sees the plan usage of the
  accounts in the pool.
