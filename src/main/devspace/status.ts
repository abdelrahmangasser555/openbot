import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withoutWorkflowBuilder } from "@openbot/contracts/ipc";
import { isNumber, isString } from "@openbot/contracts/runtime-values";
import { DEVSPACE_STATUS_FILE, readDevSpaceConfig } from "./config";
import { readJsonText } from "./json";

const SAMPLE_INTERVAL_MS = 2_000;
export const DEVSPACE_STATUS_MAX_AGE_MS = 10_000;

export interface DevSpaceStatus {
  ready: boolean;
  idle: boolean;
  inUse: boolean;
  running: boolean;
  pid: number | null;
  agentCount: number;
  nextRoutineDueAt: string | null;
  updatedAt: string | null;
  stoppedAt?: string | null;
}

export interface DevSpaceStatusOptions {
  userDataPath: string;
  ready: () => boolean;
  inUse: () => boolean;
  agentCount: () => number;
  nextRoutineDueAt: () => string | null;
  onError: (error: unknown) => void;
}

export function devSpaceStatusPath(userDataPath: string, environment: NodeJS.ProcessEnv = process.env): string {
  const configured = readDevSpaceConfig(environment)?.statusPath;
  return configured || join(userDataPath, DEVSPACE_STATUS_FILE);
}

export function writeDevSpaceStatus(path: string, status: DevSpaceStatus): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(status, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function readDevSpaceStatusFile(path: string): Partial<DevSpaceStatus> | null {
  try {
    const parsed = readJsonText(readFileSync(path, "utf8"));
    if (!parsed) return null;
    return {
      running: parsed.running === true,
      pid: isNumber(parsed.pid) ? parsed.pid : null,
      agentCount: isNumber(parsed.agentCount) ? parsed.agentCount : 0,
      nextRoutineDueAt: isString(parsed.nextRoutineDueAt) ? parsed.nextRoutineDueAt : null,
      updatedAt: isString(parsed.updatedAt) ? parsed.updatedAt : null,
    };
  } catch {
    return null;
  }
}

export function readVisibleAgentCount(agents: readonly { id: string }[]): number {
  return withoutWorkflowBuilder(agents).length;
}

export function stoppedDevSpaceStatus(previous?: Partial<DevSpaceStatus>): DevSpaceStatus {
  return {
    ready: false,
    idle: false,
    inUse: false,
    running: false,
    pid: null,
    agentCount: previous?.agentCount ?? 0,
    nextRoutineDueAt: previous?.nextRoutineDueAt ?? null,
    updatedAt: null,
    stoppedAt: new Date().toISOString(),
  };
}

export function startDevSpaceStatus(options: DevSpaceStatusOptions): () => void {
  const path = devSpaceStatusPath(options.userDataPath);
  const pid = process.pid;
  let last: DevSpaceStatus | undefined;
  let stopped = false;
  const write = () => {
    if (stopped) return;
    try {
      const ready = options.ready();
      const inUse = options.inUse();
      last = {
        ready,
        idle: ready && !inUse,
        inUse,
        running: true,
        pid,
        agentCount: options.agentCount(),
        nextRoutineDueAt: options.nextRoutineDueAt(),
        updatedAt: new Date().toISOString(),
        stoppedAt: null,
      };
      writeDevSpaceStatus(path, last);
    } catch (error) {
      options.onError(error);
    }
  };
  write();
  const timer = setInterval(write, SAMPLE_INTERVAL_MS);
  timer.unref();
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    process.removeListener("exit", stop);
    try {
      const current = readDevSpaceStatusFile(path);
      // A later instance may already own this status file.
      if (current?.running && isNumber(current.pid) && current.pid !== pid) return;
      writeDevSpaceStatus(path, stoppedDevSpaceStatus(last));
    } catch (error) {
      options.onError(error);
    }
  };
  process.once("exit", stop);
  return stop;
}
