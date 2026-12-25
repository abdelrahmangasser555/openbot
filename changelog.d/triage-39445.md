### Fixed

- Let the commands that an agent runs use the libraries of your Linux system. Before, the OpenBot
  AppImage gave them its own older copies, so `notify-send` stopped with an "undefined symbol" error
  on Arch Linux and Omarchy.
