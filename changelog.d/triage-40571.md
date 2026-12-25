### Fixed

- After OpenBot starts, the models of a provider now show as soon as that provider is ready. Before, the
  model list stayed empty until every other provider had started and sent its models, so an agent could say
  "OpenCode is ready, but it lists no models now" although OpenCode had models. On a joined server, that
  server must also be on the new version.
