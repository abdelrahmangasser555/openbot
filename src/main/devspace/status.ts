import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withoutWorkflowBuilder } from "@openbot/contracts/ipc";
import { isNumber, isString } from "@openbot/contracts/runtime-values";
import { DEVSPACE_ASSISTANT_APP_NAME, DEVSPACE_ASSISTANT_APP_SLUG } from "./brand";
import { closeDevSpaceBridge } from "./bridge";
import { DEVSPACE_STATUS_FILE, type DevSpaceExecutionMode, readDevSpaceConfig } from "./config";
import { readJsonText } from "./json";
import { DEVSPACE_CONTRACT_VERSION, DEVSPACE_RELEASE } from "./release";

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
  appId?: "openbot";
  displayName?: string;
  brandSlug?: string;
  version?: string;
  contractVersion?: number;
  executionMode?: DevSpaceExecutionMode;
  subscription?: "pooled" | "personal";
  subscriptionLocked?: boolean;
  workspacesDir?: string;
  g3CodeConfigured?: boolean;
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
      ...releaseMetadata({
        ...(parsed.appId === "openbot" ? { appId: "openbot" as const } : {}),
        ...(isString(parsed.displayName) ? { displayName: parsed.displayName } : {}),
        ...(isString(parsed.brandSlug) ? { brandSlug: parsed.brandSlug } : {}),
        ...(isString(parsed.version) ? { version: parsed.version } : {}),
        ...(isNumber(parsed.contractVersion) ? { contractVersion: parsed.contractVersion } : {}),
        ...(parsed.executionMode === "remote" || parsed.executionMode === "local"
          ? { executionMode: parsed.executionMode }
          : {}),
        ...(parsed.subscription === "pooled" || parsed.subscription === "personal"
          ? { subscription: parsed.subscription }
          : {}),
        ...(typeof parsed.subscriptionLocked === "boolean" ? { subscriptionLocked: parsed.subscriptionLocked } : {}),
        ...(isString(parsed.workspacesDir) ? { workspacesDir: parsed.workspacesDir } : {}),
        ...(typeof parsed.g3CodeConfigured === "boolean" ? { g3CodeConfigured: parsed.g3CodeConfigured } : {}),
      }),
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
    ...releaseMetadata(previous),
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

function releaseMetadata(previous?: Partial<DevSpaceStatus>): Partial<DevSpaceStatus> {
  if (!previous) return {};
  const result: Partial<DevSpaceStatus> = {};
  if (previous.appId !== undefined) result.appId = previous.appId;
  if (previous.displayName !== undefined) result.displayName = previous.displayName;
  if (previous.brandSlug !== undefined) result.brandSlug = previous.brandSlug;
  if (previous.version !== undefined) result.version = previous.version;
  if (previous.contractVersion !== undefined) result.contractVersion = previous.contractVersion;
  if (previous.executionMode !== undefined) result.executionMode = previous.executionMode;
  if (previous.subscription !== undefined) result.subscription = previous.subscription;
  if (previous.subscriptionLocked !== undefined) result.subscriptionLocked = previous.subscriptionLocked;
  if (previous.workspacesDir !== undefined) result.workspacesDir = previous.workspacesDir;
  if (previous.g3CodeConfigured !== undefined) result.g3CodeConfigured = previous.g3CodeConfigured;
  return result;
}

export function startDevSpaceStatus(options: DevSpaceStatusOptions): () => void {
  const path = devSpaceStatusPath(options.userDataPath);
  const pid = process.pid;
  const config = readDevSpaceConfig();
  const metadata: Partial<DevSpaceStatus> = config
    ? {
        appId: "openbot",
        displayName: DEVSPACE_ASSISTANT_APP_NAME,
        brandSlug: DEVSPACE_ASSISTANT_APP_SLUG,
        version: DEVSPACE_RELEASE.version,
        contractVersion: DEVSPACE_CONTRACT_VERSION,
        executionMode: config.executionMode,
        subscription: config.subscription,
        subscriptionLocked: config.subscriptionLocked,
        workspacesDir: config.workspacesDir,
        g3CodeConfigured: config.g3 !== null,
      }
    : {};
  let last: DevSpaceStatus | undefined;
  let stopped = false;
  const write = () => {
    if (stopped) return;
    try {
      const ready = options.ready();
      const inUse = options.inUse();
      last = {
        ...metadata,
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
    void closeDevSpaceBridge().catch(options.onError);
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
