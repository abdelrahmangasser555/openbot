import { spawn } from "node:child_process";
import { existsSync, openSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { DEVSPACE_ASSISTANT_APP_NAME } from "../../src/main/devspace/brand";
import { type DevSpaceConfig, readDevSpaceConfig } from "../../src/main/devspace/config";
import { runningDevSpacePid } from "../../src/main/devspace/instance";
import { assertDevSpaceRelease } from "../../src/main/devspace/release";
import { withoutElectronRuntimeFlags } from "../electron-spawn-env";
import { packageCommand, resolvePackageBin } from "../package-bin";
import { ensureDevSpacePaths, resolveDevSpacePaths } from "./paths";

const logger = createOpenBotLogger("devspace-start", (line) => process.stderr.write(`${line}\n`));
const projectRoot = resolve(import.meta.dirname, "../..");

function bundledClaude(): string | null {
  const path = join(
    projectRoot,
    "node_modules",
    "@anthropic-ai",
    `claude-agent-sdk-${process.platform}-${process.arch}`,
    "claude",
  );
  return existsSync(path) ? path : null;
}

function claudePathEnvironment(): NodeJS.ProcessEnv {
  if (process.env.OPENBOT_CLAUDE_PATH) return {};
  const path = bundledClaude();
  return path ? { OPENBOT_CLAUDE_PATH: path } : {};
}

const paths = resolveDevSpacePaths();
let config: DevSpaceConfig;
try {
  const parsed = readDevSpaceConfig({ ...process.env, OPENBOT_DEVSPACE: "1" });
  if (!parsed) throw new Error("DevSpace configuration is missing.");
  config = parsed;
  assertDevSpaceRelease(config.expectedVersion);
} catch (error) {
  logger.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
ensureDevSpacePaths(paths);
const running = runningDevSpacePid(paths);
if (running !== null) {
  logger.error(`${DEVSPACE_ASSISTANT_APP_NAME} is already running for this data directory (pid ${running}).`);
  process.exit(1);
}
const logFd = openSync(paths.logFile, "a");
const packaged = process.env.DEVSPACE_OPENBOT_EXECUTABLE?.trim() ?? "";
if (packaged && !existsSync(packaged)) {
  logger.error("DEVSPACE_OPENBOT_EXECUTABLE does not exist.");
  process.exit(1);
}
const { command, args } = packaged
  ? { command: resolve(packaged), args: [`--user-data-dir=${paths.userData}`] }
  : packageCommand(resolvePackageBin(projectRoot, "electron-vite"), [
      "preview",
      "--",
      `--user-data-dir=${paths.userData}`,
    ]);
const launchHome = process.env.HOME ?? homedir();
const environment = {
  ...withoutElectronRuntimeFlags(process.env),
  HOME: paths.home,
  DISPLAY: process.env.DISPLAY ?? ":1",
  XAUTHORITY: process.env.XAUTHORITY || join(launchHome, ".Xauthority"),
  ...(packaged
    ? {}
    : {
        OPENBOT_APP_VARIANT: "preview",
        OPENBOT_DEV_REMOTE_DEBUGGING_PORT: process.env.OPENBOT_DEV_REMOTE_DEBUGGING_PORT ?? "9334",
        OPENBOT_DEV_REMOTE_ROLE: process.env.OPENBOT_DEV_REMOTE_ROLE ?? "host",
        OPENBOT_AUTH_API_URL: process.env.OPENBOT_AUTH_API_URL ?? "http://127.0.0.1:3100",
      }),
  OPENBOT_DEVSPACE: "1",
  OPENBOT_DEVSPACE_DATA: paths.dataRoot,
  OPENBOT_DEVSPACE_STATUS_FILE: paths.statusFile,
  ...(config.executionMode === "local" ? { DEVSPACE_USER_HOME: process.env.DEVSPACE_USER_HOME || launchHome } : {}),
  ...claudePathEnvironment(),
};
const child = spawn(command, args, {
  cwd: projectRoot,
  env: environment,
  detached: true,
  stdio: ["ignore", logFd, logFd],
});
if (!child.pid) {
  logger.error(`${DEVSPACE_ASSISTANT_APP_NAME} did not start.`);
  process.exit(1);
}
writeFileSync(paths.pidFile, `${child.pid}\n`);
child.unref();
process.stdout.write(`${child.pid}\n`);
