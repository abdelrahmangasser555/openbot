import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withoutWorkflowBuilder } from "@openbot/contracts/ipc";
import { DEVSPACE_STATUS_FILE, readDevSpaceConfig } from "./config";

const SAMPLE_INTERVAL_MS = 2_000;
export const DEVSPACE_STATUS_MAX_AGE_MS = 10_000;

export interface DevSpaceStatus {
  ready: boolean;
  idle: boolean;
  inUse: boolean;
  running: boolean;
  pid: number;
  agentCount: number;
  nextRoutineDueAt: string | null;
  updatedAt: string;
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
  const temporary = `${path}.${status.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(temporary, path);
}

export function readVisibleAgentCount(agents: readonly { id: string }[]): number {
  return withoutWorkflowBuilder(agents).length;
}

export function stoppedDevSpaceStatus(pid: number, previous?: Partial<DevSpaceStatus>): DevSpaceStatus {
  return {
    ready: false,
    idle: false,
    inUse: false,
    running: false,
    pid,
    agentCount: previous?.agentCount ?? 0,
    nextRoutineDueAt: previous?.nextRoutineDueAt ?? null,
    updatedAt: new Date().toISOString(),
  };
}

export function startDevSpaceStatus(options: DevSpaceStatusOptions): () => void {
  const path = devSpaceStatusPath(options.userDataPath);
  const pid = process.pid;
  let last: DevSpaceStatus | undefined;
  const write = () => {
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
      };
      writeDevSpaceStatus(path, last);
    } catch (error) {
      options.onError(error);
    }
  };
  write();
  const timer = setInterval(write, SAMPLE_INTERVAL_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    try {
      writeDevSpaceStatus(path, stoppedDevSpaceStatus(pid, last));
    } catch (error) {
      options.onError(error);
    }
  };
}
