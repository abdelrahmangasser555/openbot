### Fixed

- Proactivity checks of an agent on a Gemini Orchestrator model now use Gemini 4 Neon at low effort. Before, a check
  could take longer than its limit of 2 minutes, and the messages of the agent waited for days. The chat of the agent
  stays on the Orchestrator.
