### Fixed

- A message in an agent's main chat now starts as soon as its model is available again, also while a thread of the agent works. Before, when another agent reached the limit of the same model, the message could stay in the queue for hours after the limit ended. It also starts when you choose another model of the same provider.
