import { readdirSync, readFileSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { DEVSPACE_STATUS_MAX_AGE_MS, type DevSpaceStatus } from "./status";

export interface DevSpaceInstancePaths {
  dataRoot: string;
  userData: string;
  pidFile: string;
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function processCommand(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
  } catch {
    return "";
  }
}

export function processBelongsToDataDir(pid: number, paths: DevSpaceInstancePaths): boolean {
  if (!pidAlive(pid)) return false;
  const command = processCommand(pid);
  return command.includes(paths.userData);
}

export function listProcessIds(): number[] {
  try {
    return readdirSync("/proc").flatMap((name) => (/^\d+$/.test(name) ? [Number(name)] : []));
  } catch {
    return [];
  }
}

export function findDevSpacePids(paths: DevSpaceInstancePaths): number[] {
  return listProcessIds().filter((pid) => processBelongsToDataDir(pid, paths));
}

export function readPidFile(path: string): number | null {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

export function runningDevSpacePid(paths: DevSpaceInstancePaths): number | null {
  const recorded = readPidFile(paths.pidFile);
  if (recorded !== null && processBelongsToDataDir(recorded, paths)) return recorded;
  return findDevSpacePids(paths)[0] ?? null;
}

export function statusIsFresh(updatedAt: string, now = Date.now(), maxAgeMs = DEVSPACE_STATUS_MAX_AGE_MS): boolean {
  const stamped = Date.parse(updatedAt);
  if (!Number.isFinite(stamped)) return false;
  const age = now - stamped;
  return age >= 0 && age <= maxAgeMs;
}

export function statusOwnerIsLive(status: DevSpaceStatus, paths: DevSpaceInstancePaths): boolean {
  return status.running && processBelongsToDataDir(status.pid, paths) && statusIsFresh(status.updatedAt);
}

function killPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      return;
    }
  }
}

export async function stopDevSpaceInstance(paths: DevSpaceInstancePaths): Promise<boolean> {
  const pids = new Set(findDevSpacePids(paths));
  const recorded = readPidFile(paths.pidFile);
  if (recorded !== null && processBelongsToDataDir(recorded, paths)) pids.add(recorded);
  if (pids.size === 0) {
    rmSync(paths.pidFile, { force: true });
    return false;
  }
  for (const pid of pids) killPid(pid, "SIGTERM");
  const deadline = Date.now() + 30_000;
  while ([...pids].some((pid) => pidAlive(pid)) && Date.now() < deadline) await delay(200);
  for (const pid of pids) {
    if (pidAlive(pid)) killPid(pid, "SIGKILL");
  }
  rmSync(paths.pidFile, { force: true });
  return true;
}
