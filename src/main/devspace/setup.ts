import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withoutWorkflowBuilder } from "@openbot/contracts/ipc";
import { isString } from "@openbot/contracts/runtime-values";
import type { Logger } from "@openbot/logging";
import { toLogValue } from "@openbot/logging";
import { Effect, Result } from "effect";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { readSetupState, writeSetupState } from "../setup-store";
import {
  DEVSPACE_BOT_AVATAR_SEED,
  DEVSPACE_BOT_DESCRIPTION,
  DEVSPACE_BOT_MODEL,
  DEVSPACE_BOT_NAME,
  DEVSPACE_BOT_TITLE,
  DEVSPACE_SETUP_FILE,
  readDevSpaceConfig,
} from "./config";
import { readJsonText } from "./json";
import { loadDevSpaceMcpServers, toMcpServerConfig } from "./mcp";

interface DevSpaceSetupRecord {
  version: 1;
  agentId: string;
  createdAt: string;
}

function setupRecordPath(userDataPath: string): string {
  return join(userDataPath, DEVSPACE_SETUP_FILE);
}

async function readSetupRecord(userDataPath: string): Promise<DevSpaceSetupRecord | null> {
  const path = setupRecordPath(userDataPath);
  if (!existsSync(path)) return null;
  try {
    const parsed = readJsonText(await readFile(path, "utf8"));
    if (!parsed) return null;
    if (parsed.version !== 1) return null;
    const agentId = parsed.agentId;
    const createdAt = parsed.createdAt;
    if (!isString(agentId) || !isString(createdAt)) return null;
    return { version: 1, agentId, createdAt };
  } catch {
    return null;
  }
}

async function writeSetupRecord(userDataPath: string, agentId: string): Promise<void> {
  const record: DevSpaceSetupRecord = { version: 1, agentId, createdAt: new Date().toISOString() };
  await writeFile(setupRecordPath(userDataPath), `${JSON.stringify(record, null, 2)}\n`);
}

export async function prepareDevSpaceFirstStart(setupFile: string): Promise<void> {
  if (!readDevSpaceConfig()) return;
  const setup = await runCauseEffect(readSetupState(setupFile));
  if (setup.completed) return;
  await runCauseEffect(
    writeSetupState(setupFile, {
      preferredProvider: "claude",
      preferredModel: DEVSPACE_BOT_MODEL,
    }),
  );
}

export interface ApplyDevSpaceSetupOptions {
  service: AgentService;
  userDataPath: string;
  logger: Pick<Logger, "info" | "warn">;
}

export const applyDevSpaceSetup = Effect.fn("applyDevSpaceSetup")(function* ({
  service,
  userDataPath,
  logger,
}: ApplyDevSpaceSetupOptions) {
  const config = readDevSpaceConfig();
  if (!config) return;
  const visible = withoutWorkflowBuilder(service.listAgents());
  const record = yield* Effect.promise(() => readSetupRecord(userDataPath));
  if (record) {
    logger.info("DevSpace kept the bot from the first start.", { agentId: record.agentId });
  } else if (visible.length === 0) {
    const created = yield* Effect.result(
      service.createAgentProfile({
        name: DEVSPACE_BOT_NAME,
        title: DEVSPACE_BOT_TITLE,
        description: DEVSPACE_BOT_DESCRIPTION,
        avatarSeed: DEVSPACE_BOT_AVATAR_SEED,
        avatarHue: null,
        provider: "claude",
        model: DEVSPACE_BOT_MODEL,
        startOnRunnableProvider: false,
        keepUnlistedModel: true,
      }),
    );
    if (Result.isSuccess(created)) {
      yield* Effect.promise(() => writeSetupRecord(userDataPath, created.success.id));
      logger.info("DevSpace created the first bot.", { agentId: created.success.id });
    } else logger.warn("DevSpace could not create the first bot.", toLogValue(created.failure));
  } else {
    const first = visible[0];
    if (first) yield* Effect.promise(() => writeSetupRecord(userDataPath, first.id));
    logger.info("DevSpace found a bot already on this machine.", { agentCount: visible.length });
  }
  const loaded = yield* Effect.result(
    Effect.tryPromise({ try: () => loadDevSpaceMcpServers(config), catch: (cause) => cause }),
  );
  const servers = Result.isSuccess(loaded) ? loaded.success : [];
  if (Result.isFailure(loaded)) logger.warn("DevSpace could not read the MCP config.", toLogValue(loaded.failure));
  const saved = service.listMcpServers();
  for (const server of servers) {
    const existing = saved.find((row) => row.name.toLowerCase() === server.name.toLowerCase());
    yield* service.saveMcpServer({ config: toMcpServerConfig(server, existing?.id ?? "") }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          logger.warn("DevSpace could not save an MCP server.", toLogValue(error));
        }),
      ),
    );
  }
});
