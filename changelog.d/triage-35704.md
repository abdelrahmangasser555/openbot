### Fixed

- Gemini now starts again by itself after a short network failure. OpenBot tries again after 5, 10 and 20
  seconds. Before, Gemini stayed in error until the next message or a refresh. An agent on a server gets
  this when the server is also on this version.
