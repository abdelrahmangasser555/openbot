import { createOpenBotLogger } from "@openbot/logging";
import { DEVSPACE_ASSISTANT_APP_NAME } from "../../src/main/devspace/brand";
import { stopDevSpaceInstance } from "../../src/main/devspace/instance";
import { resolveDevSpacePaths } from "./paths";

const logger = createOpenBotLogger("devspace-stop", (line) => process.stderr.write(`${line}\n`));
const paths = resolveDevSpacePaths();
const stopped = await stopDevSpaceInstance(paths);
if (!stopped) logger.info(`${DEVSPACE_ASSISTANT_APP_NAME} is not running.`);
process.stdout.write("stopped\n");
