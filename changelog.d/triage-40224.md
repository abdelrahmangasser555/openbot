### Fixed

- Agents that fill a saved password, a sign-in code or a card in the browser, or that click in your
  shared Chrome tabs, now know from the start that an element reference needs its page revision.
  Before, OpenBot refused such a call when the revision was missing, and the agent had to try again.
