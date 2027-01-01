import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readDevSpaceConfig } from "../../src/main/devspace/config";
import { startDevSpaceHeadless } from "../../src/main/devspace/headless";
import { createDevSpaceHeadlessIpc } from "../../src/main/devspace/headless-ipc";
import { startDevSpaceLauncher, stopDevSpaceLauncher } from "../../src/main/devspace/launcher";

const root = resolve(import.meta.dir, "../..");
const userId = (process.env.DEVSPACE_USER_ID || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
const userHome = process.env.DEVSPACE_USER_HOME?.trim() || homedir();
const dataRoot = process.env.OPENBOT_DEVSPACE_DATA?.trim() || join(userHome, ".devspace", "devsist-data", userId);
mkdirSync(dataRoot, { recursive: true, mode: 0o700 });

const environment: NodeJS.ProcessEnv = {
  ...process.env,
  OPENBOT_DEVSPACE: process.env.OPENBOT_DEVSPACE || "1",
  DEVSPACE_LAUNCHER: process.env.DEVSPACE_LAUNCHER || "1",
  OPENBOT_DEVSPACE_DATA: dataRoot,
  OPENBOT_DEVSPACE_RENDERER_DIR: process.env.OPENBOT_DEVSPACE_RENDERER_DIR?.trim() || resolve(root, "out/renderer"),
};

const config = readDevSpaceConfig(environment);
if (!config) {
  process.stderr.write("Devsist config unavailable. Set OPENBOT_DEVSPACE=1.\n");
  process.exit(1);
}

const headless = await startDevSpaceHeadless({
  config,
  userDataPath: dataRoot,
  home: userHome,
  environment,
});
if (!headless) {
  process.stderr.write("Devsist headless backend failed to initialize.\n");
  process.exit(1);
}

const launcher = await startDevSpaceLauncher({ environment, config });
if (!launcher) {
  await headless.close();
  process.stderr.write("Devsist launcher HTTP did not start. Set OPENBOT_DEVSPACE=1 and a launcher port.\n");
  process.exit(1);
}

const ipc = createDevSpaceHeadlessIpc({
  config,
  headless,
  userDataPath: dataRoot,
  environment,
  getBriefing: () => launcher.briefing(),
  getUser: () => {
    const sess = launcher.session();
    const email = environment.DEVSPACE_USER_EMAIL?.trim() || "user@devspace.local";
    const name = sess?.userName || environment.DEVSPACE_USER_NAME?.trim() || config.userName || email;
    return { id: sess?.userId || userId, email, name };
  },
  broadcast: (channel, args) => launcher.broadcast(channel, args),
});
launcher.setIpc(ipc);

process.stdout.write(
  `devsist ready mode=headless-bun port=${launcher.port} origin=${launcher.origin} stage=${launcher.stage()} tokenFile=${environment.DEVSPACE_TOKEN_FILE ? "yes" : "no"} g3=${config.g3 ? "on" : "off"}\n`,
);

const stop = async () => {
  await stopDevSpaceLauncher();
  await headless.close();
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
