### Fixed

- Show when Retry on a workflow step ran and the step failed again. The step now says "Failed · attempt 2", and the run in Runs shows the time of the last retry with a retry mark. Before, the step and the run looked the same as before the retry.
- Retry on a workflow step now uses the run that is open. Before, when you opened an older run in Runs and clicked Retry on its failed step, OpenBot ran the step of the latest run again.
