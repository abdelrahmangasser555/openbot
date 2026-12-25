### Fixed

- OpenBot no longer stops a turn when an agent sends the same step several times at once and all of them fail, for
  example when a long reply of an OpenCode model reaches its output limit. The agent can now read the errors and finish
  its answer. An agent that repeats the same failed step again and again is still stopped. For a server that you joined,
  the server must also be on the new version.
