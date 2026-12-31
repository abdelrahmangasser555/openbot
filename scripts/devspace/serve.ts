import { startDevSpaceLauncher, stopDevSpaceLauncher } from "../../src/main/devspace/launcher";

const environment: NodeJS.ProcessEnv = {
  ...process.env,
  OPENBOT_DEVSPACE: process.env.OPENBOT_DEVSPACE || "1",
  DEVSPACE_LAUNCHER: process.env.DEVSPACE_LAUNCHER || "1",
};

const launcher = await startDevSpaceLauncher({ environment });
if (!launcher) {
  process.stderr.write("Devsist launcher HTTP did not start. Set OPENBOT_DEVSPACE=1 and a launcher port.\n");
  process.exit(1);
}
process.stdout.write(
  `devsist ready port=${launcher.port} origin=${launcher.origin} tokenFile=${environment.DEVSPACE_TOKEN_FILE ? "yes" : "no"}\n`,
);

const stop = async () => {
  await stopDevSpaceLauncher();
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
