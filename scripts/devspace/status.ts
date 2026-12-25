import { readFileSync } from "node:fs";
import { isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { resolveDevSpacePaths } from "./paths";

const paths = resolveDevSpacePaths();
const wantIdle = process.argv.includes("--idle");
const wantReady = process.argv.includes("--ready") || !wantIdle;

interface StatusFile {
  ready: boolean;
  idle: boolean;
  inUse: boolean;
  agentCount: number;
  nextRoutineDueAt: string | null;
  updatedAt: string;
}

function readStatus(): StatusFile | null {
  try {
    const parsed = JSON.parse(readFileSync(paths.statusFile, "utf8"));
    if (
      !isDynamicRecord(parsed) ||
      !isBoolean(parsed.ready) ||
      !isBoolean(parsed.idle) ||
      !isBoolean(parsed.inUse) ||
      !isNumber(parsed.agentCount) ||
      !(parsed.nextRoutineDueAt === null || isString(parsed.nextRoutineDueAt)) ||
      !isString(parsed.updatedAt)
    )
      return null;
    return {
      ready: parsed.ready,
      idle: parsed.idle,
      inUse: parsed.inUse,
      agentCount: parsed.agentCount,
      nextRoutineDueAt: parsed.nextRoutineDueAt,
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

const status = readStatus();
if (!status) {
  process.stderr.write("OpenBot is not ready.\n");
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(status)}\n`);
if (wantReady && !status.ready) process.exit(1);
if (wantIdle && !status.idle) process.exit(1);
