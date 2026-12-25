import { createOpenBotLogger } from "@openbot/logging";
import { stopDevSpaceInstance } from "../../src/main/devspace/instance";
import { resolveDevSpacePaths } from "./paths";

const logger = createOpenBotLogger("devspace-stop", (line) => process.stderr.write(`${line}\n`));
const paths = resolveDevSpacePaths();
const stopped = await stopDevSpaceInstance(paths);
if (!stopped) logger.info("OpenBot is not running.");
process.stdout.write("stopped\n");
