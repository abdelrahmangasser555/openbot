### Fixed

- On Windows, an agent that you delete now goes away at once, also when its folder is still in use. OpenBot removes the
  folder later by itself, also after a restart, and tells you when another program keeps the folder open. Before, the
  agent stayed in the list as ready, and a restart lost the delete. For a server that you joined, the server must also
  be on the new version.
