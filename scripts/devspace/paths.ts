import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export interface DevSpacePaths {
  dataRoot: string;
  home: string;
  userData: string;
  statusFile: string;
  pidFile: string;
  logFile: string;
}

export function resolveDevSpacePaths(dataRoot = process.env.OPENBOT_DEVSPACE_DATA ?? ""): DevSpacePaths {
  const root = resolve(dataRoot.trim());
  if (!dataRoot.trim()) throw new Error("Set OPENBOT_DEVSPACE_DATA to the data directory.");
  const home = root;
  const userData = join(root, ".config", "OpenBot");
  return {
    dataRoot: root,
    home,
    userData,
    statusFile: process.env.OPENBOT_DEVSPACE_STATUS_FILE?.trim()
      ? resolve(process.env.OPENBOT_DEVSPACE_STATUS_FILE.trim())
      : join(userData, "devspace-status-v1.json"),
    pidFile: join(root, "openbot.pid"),
    logFile: join(root, "openbot.log"),
  };
}

export function ensureDevSpacePaths(paths: DevSpacePaths): void {
  mkdirSync(paths.userData, { recursive: true });
  mkdirSync(join(paths.home, "OpenBot", "Agents"), { recursive: true });
}
