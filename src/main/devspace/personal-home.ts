import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isString } from "@openbot/contracts/runtime-values";
import type { DevSpaceConfig } from "./config";
import { readJsonText } from "./json";

const RECORD = "devspace-personal-home-v1.json";

function linkTarget(path: string): string | null {
  try {
    return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
  } catch {
    return null;
  }
}

/**
 * The launcher gives OpenBot an isolated HOME. In personal mode, connect that
 * HOME to the user's own Claude and Codex sign-ins without copying credentials.
 */
export function prepareDevSpacePersonalHome(
  config: DevSpaceConfig,
  userDataPath: string,
  environment: NodeJS.ProcessEnv = process.env,
  currentHome = homedir(),
): void {
  const recordPath = join(userDataPath, RECORD);
  let previous = null;
  try {
    previous = readJsonText(readFileSync(recordPath, "utf8"));
  } catch {
    previous = null;
  }
  if (previous) {
    for (const [name, target] of Object.entries(previous)) {
      if (![".claude", ".claude.json", ".codex"].includes(name) || !isString(target)) continue;
      const path = join(currentHome, name);
      if (linkTarget(path) === target) rmSync(path, { force: true });
    }
    rmSync(recordPath, { force: true });
  }
  if (config.executionMode !== "local" || resolve(config.userHome) === resolve(currentHome)) return;

  const created: { [name: string]: string } = {};
  const entries = [
    { name: ".claude", directory: true, skip: Boolean(environment.CLAUDE_CONFIG_DIR?.trim()) },
    { name: ".claude.json", directory: false, skip: Boolean(environment.CLAUDE_CONFIG_DIR?.trim()) },
    { name: ".codex", directory: true, skip: Boolean(environment.CODEX_HOME?.trim()) },
  ];
  for (const entry of entries) {
    if (entry.skip) continue;
    const source = join(config.userHome, entry.name);
    const destination = join(currentHome, entry.name);
    let occupied = false;
    try {
      lstatSync(destination);
      occupied = true;
    } catch {
      occupied = false;
    }
    if (occupied) continue;
    if (!existsSync(source)) continue;
    symlinkSync(source, destination, entry.directory ? (process.platform === "win32" ? "junction" : "dir") : "file");
    created[entry.name] = source;
  }
  mkdirSync(userDataPath, { recursive: true });
  writeFileSync(recordPath, `${JSON.stringify(created, null, 2)}\n`, { mode: 0o600 });
}
