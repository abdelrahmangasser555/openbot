import { readFileSync } from "node:fs";
import { isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { DEVSPACE_ASSISTANT_APP_NAME } from "../../src/main/devspace/brand";
import { statusOwnerIsLive } from "../../src/main/devspace/instance";
import { DEVSPACE_CONTRACT_VERSION, DEVSPACE_RELEASE } from "../../src/main/devspace/release";
import { type DevSpaceStatus, readDevSpaceStatusFile } from "../../src/main/devspace/status";
import { resolveDevSpacePaths } from "./paths";

const paths = resolveDevSpacePaths();
const wantIdle = process.argv.includes("--idle");
const wantReady = process.argv.includes("--ready") || !wantIdle;

function readStatus(): DevSpaceStatus | null {
  try {
    const parsed = JSON.parse(readFileSync(paths.statusFile, "utf8"));
    if (
      !isDynamicRecord(parsed) ||
      !isBoolean(parsed.ready) ||
      !isBoolean(parsed.idle) ||
      !isBoolean(parsed.inUse) ||
      !isBoolean(parsed.running) ||
      !(isNumber(parsed.pid) || (parsed.running === false && parsed.pid === null)) ||
      !isNumber(parsed.agentCount) ||
      !(parsed.nextRoutineDueAt === null || isString(parsed.nextRoutineDueAt)) ||
      !(isString(parsed.updatedAt) || (parsed.running === false && parsed.updatedAt === null))
    )
      return null;
    if (!(isNumber(parsed.pid) || parsed.pid === null) || !(isString(parsed.updatedAt) || parsed.updatedAt === null))
      return null;
    const metadata = readDevSpaceStatusFile(paths.statusFile);
    return {
      ...metadata,
      ready: parsed.ready,
      idle: parsed.idle,
      inUse: parsed.inUse,
      running: parsed.running,
      pid: parsed.pid,
      agentCount: parsed.agentCount,
      nextRoutineDueAt: parsed.nextRoutineDueAt,
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

const status = readStatus();
if (process.argv.includes("--json")) {
  const live = status !== null && statusOwnerIsLive(status, paths);
  const expected = process.env.DEVSPACE_EXPECTED_VERSION?.trim() ?? "";
  const versionMatches = !expected || status?.version === expected;
  const healthy = live && status.ready && versionMatches;
  process.stdout.write(
    `${JSON.stringify({
      appId: DEVSPACE_RELEASE.appId,
      displayName: DEVSPACE_ASSISTANT_APP_NAME,
      brandSlug: DEVSPACE_RELEASE.brandSlug,
      contractVersion: DEVSPACE_CONTRACT_VERSION,
      installedVersion: DEVSPACE_RELEASE.version,
      healthy,
      state: healthy ? "ready" : live ? "starting" : "stopped",
      versionMatches,
      status: status
        ? live
          ? status
          : { ...status, running: false, ready: false, idle: false, inUse: false, pid: null, updatedAt: null }
        : null,
    })}\n`,
  );
  process.exit(healthy ? 0 : 1);
}
if (!status || !statusOwnerIsLive(status, paths)) {
  process.stderr.write(`${DEVSPACE_ASSISTANT_APP_NAME} is not ready.\n`);
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(status)}\n`);
if (wantReady && !status.ready) process.exit(1);
if (wantIdle && !status.idle) process.exit(1);
