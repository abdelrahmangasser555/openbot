import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  DEVSPACE_STATUS_MAX_AGE_MS,
  type DevSpaceStatus,
  readDevSpaceStatusFile,
  stoppedDevSpaceStatus,
  writeDevSpaceStatus,
} from "./status";

export interface DevSpaceInstancePaths {
  dataRoot: string;
  userData: string;
  pidFile: string;
  statusFile?: string;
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
  if (command.includes(paths.userData)) return true;
  try {
    const entries = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    return entries.includes(`OPENBOT_DEVSPACE_DATA=${paths.dataRoot}`);
  } catch {
    return false;
  }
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

function ancestorPids(pid = process.pid): Set<number> {
  const ids = new Set<number>();
  let current: number | null = pid;
  while (current && current > 1 && !ids.has(current)) {
    ids.add(current);
    current = parentPid(current);
  }
  return ids;
}

export function runningDevSpacePid(paths: DevSpaceInstancePaths, selfPid = process.pid): number | null {
  const ignore = ancestorPids(selfPid);
  const recorded = readPidFile(paths.pidFile);
  if (recorded !== null && !ignore.has(recorded) && processBelongsToDataDir(recorded, paths)) return recorded;
  return findDevSpacePids(paths).find((pid) => !ignore.has(pid)) ?? null;
}

export function statusIsFresh(
  updatedAt: string | null,
  now = Date.now(),
  maxAgeMs = DEVSPACE_STATUS_MAX_AGE_MS,
): boolean {
  if (updatedAt === null) return false;
  const stamped = Date.parse(updatedAt);
  if (!Number.isFinite(stamped)) return false;
  const age = now - stamped;
  return age >= 0 && age <= maxAgeMs;
}

export function statusOwnerIsLive(status: DevSpaceStatus, paths: DevSpaceInstancePaths): boolean {
  return (
    status.running &&
    status.pid !== null &&
    processBelongsToDataDir(status.pid, paths) &&
    statusIsFresh(status.updatedAt)
  );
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

function parentPid(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const parent = Number(fields[1]);
    return Number.isInteger(parent) ? parent : null;
  } catch {
    return null;
  }
}

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // The process may already have exited.
  }
}

function gracefulTargets(pids: ReadonlySet<number>, statusPid: number | null | undefined): number[] {
  if (typeof statusPid === "number" && pids.has(statusPid)) return [statusPid];
  const main: number[] = [];
  const wrappers: number[] = [];
  for (const pid of pids) {
    const command = processCommand(pid);
    if (/(^|\s)--type=/.test(command) || command.includes("chrome_crashpad_handler")) continue;
    if (command.includes("electron-vite")) wrappers.push(pid);
    else main.push(pid);
  }
  if (main.length > 0) {
    // Signal only the highest matching process; its children exit with it.
    return main.filter((pid) => {
      const parent = parentPid(pid);
      return parent === null || !main.includes(parent);
    });
  }
  return wrappers.length > 0 ? wrappers : [...pids];
}

export async function stopDevSpaceInstance(paths: DevSpaceInstancePaths): Promise<boolean> {
  const pids = new Set(findDevSpacePids(paths));
  const recorded = readPidFile(paths.pidFile);
  if (recorded !== null && processBelongsToDataDir(recorded, paths)) pids.add(recorded);
  const statusFile = paths.statusFile || join(paths.userData, "devspace-status-v1.json");
  const before = readDevSpaceStatusFile(statusFile);

  const finishStatus = () => {
    const current = readDevSpaceStatusFile(statusFile);
    if (!current) return;
    if (typeof current.pid === "number" && pidAlive(current.pid)) {
      // Leave a live owner alone, including one started after this stop began.
      if (processBelongsToDataDir(current.pid, paths)) return;
    }
    if (current.running || current.pid !== null || current.updatedAt !== null)
      writeDevSpaceStatus(statusFile, stoppedDevSpaceStatus(current));
  };

  if (pids.size === 0) {
    rmSync(paths.pidFile, { force: true });
    finishStatus();
    return false;
  }

  // The preview launcher forwards SIGTERM to Electron. Sending the signal to the
  // whole process group delivers it twice, and the second signal kills Electron
  // before it can write its stopped status. Ask only the main process to quit.
  const targets = gracefulTargets(pids, before?.running ? before.pid : null);
  for (const pid of targets) signalProcess(pid, "SIGTERM");
  const deadline = Date.now() + 30_000;
  while ([...pids].some((pid) => pidAlive(pid)) && Date.now() < deadline) await delay(200);
  for (const pid of pids) {
    if (pidAlive(pid) && processBelongsToDataDir(pid, paths)) killPid(pid, "SIGKILL");
  }
  const killedDeadline = Date.now() + 2_000;
  while ([...pids].some((pid) => pidAlive(pid)) && Date.now() < killedDeadline) await delay(100);
  rmSync(paths.pidFile, { force: true });
  finishStatus();
  return true;
}
