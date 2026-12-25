### Fixed

- An agent can no longer change or delete every row of a shared table by mistake. OpenBot now refuses an update or a
  delete that does not say which rows it is for, and tells the agent how to correct it. Before, one such statement
  changed all rows, also the rows of other agents. For a server that you joined, the server must also be on the new
  version.
