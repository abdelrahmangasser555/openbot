import { readFileSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createOpenBotLogger } from "@openbot/logging";
import { resolveDevSpacePaths } from "./paths";

const logger = createOpenBotLogger("devspace-stop", (line) => process.stderr.write(`${line}\n`));
const paths = resolveDevSpacePaths();

function readPid(): number | null {
  try {
    const pid = Number(readFileSync(paths.pidFile, "utf8").trim());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const pid = readPid();
if (pid === null) {
  logger.info("OpenBot is not running.");
  process.exit(0);
}
try {
  process.kill(-pid, "SIGTERM");
} catch {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    logger.warn("OpenBot was already stopped.", error instanceof Error ? error.message : String(error));
  }
}
const deadline = Date.now() + 30_000;
while (alive(pid) && Date.now() < deadline) await delay(200);
if (alive(pid)) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    process.kill(pid, "SIGKILL");
  }
}
rmSync(paths.pidFile, { force: true });
process.stdout.write("stopped\n");
