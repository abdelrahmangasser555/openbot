import { readFileSync } from "node:fs";
import { isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { statusOwnerIsLive } from "../../src/main/devspace/instance";
import type { DevSpaceStatus } from "../../src/main/devspace/status";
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
    return {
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
if (!status || !statusOwnerIsLive(status, paths)) {
  process.stderr.write("OpenBot is not ready.\n");
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(status)}\n`);
if (wantReady && !status.ready) process.exit(1);
if (wantIdle && !status.idle) process.exit(1);
