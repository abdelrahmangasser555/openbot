import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withoutWorkflowBuilder } from "@openbot/contracts/ipc";
import { DEVSPACE_STATUS_FILE, readDevSpaceConfig } from "./config";

const SAMPLE_INTERVAL_MS = 2_000;

export interface DevSpaceStatus {
  ready: boolean;
  idle: boolean;
  inUse: boolean;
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
  writeFileSync(path, `${JSON.stringify(status, null, 2)}\n`);
}

export function readVisibleAgentCount(agents: readonly { id: string }[]): number {
  return withoutWorkflowBuilder(agents).length;
}

export function startDevSpaceStatus(options: DevSpaceStatusOptions): () => void {
  const path = devSpaceStatusPath(options.userDataPath);
  const write = () => {
    try {
      const ready = options.ready();
      const inUse = options.inUse();
      writeDevSpaceStatus(path, {
        ready,
        idle: ready && !inUse,
        inUse,
        agentCount: options.agentCount(),
        nextRoutineDueAt: options.nextRoutineDueAt(),
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      options.onError(error);
    }
  };
  write();
  const timer = setInterval(write, SAMPLE_INTERVAL_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    write();
  };
}
