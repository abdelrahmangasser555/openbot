### Fixed

- A GitHub Copilot agent with Workspace only access no longer asks for approval each time a command reads its own folders: its workspace, the folders you added and the shared folder. It still asks before it reads other folders or excluded folders, and when it is not clear which files a command reads.
