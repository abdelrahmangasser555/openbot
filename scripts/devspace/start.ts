import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { DEVSPACE_ASSISTANT_APP_NAME } from "../../src/main/devspace/brand";
import { type DevSpaceConfig, readDevSpaceConfig } from "../../src/main/devspace/config";
import { startDevSpaceHeadless } from "../../src/main/devspace/headless";
import { runningDevSpacePid } from "../../src/main/devspace/instance";
import { startDevSpaceLauncher, stopDevSpaceLauncher } from "../../src/main/devspace/launcher";
import { assertDevSpaceRelease } from "../../src/main/devspace/release";
import { withoutElectronRuntimeFlags } from "../electron-spawn-env";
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
const launchHome = process.env.HOME ?? homedir();
const environment: NodeJS.ProcessEnv = {
  ...withoutElectronRuntimeFlags(process.env),
  HOME: paths.home,
  OPENBOT_DEVSPACE: "1",
  OPENBOT_DEVSPACE_DATA: paths.dataRoot,
  OPENBOT_DEVSPACE_STATUS_FILE: paths.statusFile,
  DEVSPACE_LAUNCHER: process.env.DEVSPACE_LAUNCHER || "1",
  ...(config.executionMode === "local" ? { DEVSPACE_USER_HOME: process.env.DEVSPACE_USER_HOME || launchHome } : {}),
  ...claudePathEnvironment(),
};
for (const [name, value] of Object.entries(environment)) {
  if (value === undefined) continue;
  process.env[name] = value;
}

writeFileSync(paths.pidFile, `${process.pid}\n`);

const launcher = await startDevSpaceLauncher({ environment, config });
if (!launcher) {
  logger.error("Devsist launcher HTTP did not start. Set OPENBOT_DEVSPACE=1 and PORT.");
  rmSync(paths.pidFile, { force: true });
  process.exit(1);
}

const headless = await startDevSpaceHeadless({
  config,
  userDataPath: paths.userData,
  home: paths.home,
  environment,
});
if (!headless) {
  logger.error("Devsist headless agent did not start.");
  await stopDevSpaceLauncher();
  rmSync(paths.pidFile, { force: true });
  process.exit(1);
}

const ready = `devsist ready port=${launcher.port} origin=${launcher.origin} pid=${process.pid} runtime=bun tokenFile=${
  environment.DEVSPACE_TOKEN_FILE ? "yes" : "no"
} agent=${headless.agent.id}\n`;
appendFileSync(paths.logFile, ready);
process.stdout.write(ready);

const shutdown = async (code = 0) => {
  await headless.close();
  await stopDevSpaceLauncher();
  process.exit(code);
};
process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));
