import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isAgentModel, withoutWorkflowBuilder } from "@openbot/contracts/ipc";
import { isString } from "@openbot/contracts/runtime-values";
import type { Logger } from "@openbot/logging";
import { toLogValue } from "@openbot/logging";
import { Effect, Result } from "effect";
import { readAgentInstructionsFile, saveAgentInstructionsFile } from "../../backend/agent/workspace-instructions";
import { AgentLifecycleFailed, type AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { readSetupState, writeSetupState } from "../setup-store";
import { installDevSpaceBranding } from "./branding";
import { replaceDevSpaceBridge } from "./bridge";
import {
  DEVSPACE_BOT_AVATAR_SEED,
  DEVSPACE_BOT_DESCRIPTION,
  DEVSPACE_BOT_MODEL,
  DEVSPACE_BOT_NAME,
  DEVSPACE_BOT_TITLE,
  DEVSPACE_G3_SERVER_NAME,
  DEVSPACE_SETUP_FILE,
  DEVSPACE_WORKSPACE_SERVER_NAME,
  type DevSpaceConfig,
  readDevSpaceConfig,
} from "./config";
import { mapVirtualToHost } from "./confine";
import { readJsonText } from "./json";
import { ensureSkillAdapters, startDevSpaceLauncher } from "./launcher";
import { loadDevSpaceMcpServers, toMcpServerConfig } from "./mcp";
import { prepareDevSpacePersonalHome } from "./personal-home";
import { assertDevSpaceRelease } from "./release";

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
  const config = readDevSpaceConfig();
  if (!config) return;
  assertDevSpaceRelease(config.expectedVersion);
  await installDevSpaceBranding();
  prepareDevSpacePersonalHome(config, dirname(setupFile));
  await startDevSpaceLauncher({ config });
  const setup = await runCauseEffect(readSetupState(setupFile));
  if (setup.completed) return;
  await runCauseEffect(
    writeSetupState(setupFile, {
      preferredProvider: config.localProvider,
      preferredModel: initialModel(config),
    }),
  );
}

function initialModel(config: DevSpaceConfig) {
  const model = config.executionMode === "local" && config.localModel ? config.localModel : DEVSPACE_BOT_MODEL;
  if (!isAgentModel(model)) throw new Error("DEVSPACE_LOCAL_MODEL is not a valid model.");
  return model;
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
        provider: config.localProvider,
        model: initialModel(config),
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
  if (config.workspacesDir || config.g3) {
    const current = yield* Effect.promise(() => readSetupRecord(userDataPath));
    const agent = current ? service.listAgents().find((item) => item.id === current.agentId) : undefined;
    if (agent) {
      yield* Effect.tryPromise({
        try: async () => {
          if (config.workspacesDir) {
            await mkdir(config.workspacesDir, { recursive: true });
          }
        },
        catch: (cause) => new AgentLifecycleFailed({ operation: "prepare DevSpace workspaces", cause }),
      });
      if (config.workspacesDir) {
        const folders = agent.additionalFolders ?? [];
        const statePath = join(userDataPath, "devspace-workspace-v1.json");
        const previous = yield* Effect.promise(async () => {
          try {
            const value = readJsonText(await readFile(statePath, "utf8"));
            return value && isString(value.workspacesDir) ? value.workspacesDir : "";
          } catch {
            return "";
          }
        });
        const extras = extraWorkspaceFolders(config);
        const kept = folders.filter((folder) => folder !== previous || extras.includes(folder));
        const next = [...kept, ...extras.filter((folder) => !kept.includes(folder))];
        if (next.length !== folders.length || next.some((folder, index) => folder !== folders[index])) {
          yield* service.updateAgent({ agentId: agent.id, additionalFolders: next });
        }
        yield* Effect.tryPromise({
          try: () =>
            ensureSkillAdapters({
              agentWorkspace: agent.workspacePath,
              skillsDir: config.skillsDir,
              brainDir: config.brainDir,
              hostRoot: config.workspacesDir,
            }),
          catch: (cause) => new AgentLifecycleFailed({ operation: "link DevSpace skills", cause }),
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              logger.warn("DevSpace could not link skills or brain folders.", toLogValue(error));
            }),
          ),
        );
        yield* Effect.promise(() =>
          writeFile(statePath, `${JSON.stringify({ workspacesDir: config.workspacesDir }, null, 2)}\n`, {
            mode: 0o600,
          }),
        );
      }
      const instructions = yield* Effect.result(readAgentInstructionsFile(agent.workspacePath));
      if (Result.isSuccess(instructions)) {
        const before = instructions.success.text;
        const block = devSpaceInstructions(config);
        const after = replaceInstructions(before, block);
        if (after !== before) {
          yield* saveAgentInstructionsFile(agent.workspacePath, after, before).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                logger.warn("DevSpace could not update the Assistant instructions.", toLogValue(error));
              }),
            ),
          );
        }
      }
    }
  }

  const servers = yield* Effect.tryPromise({
    try: () => loadDevSpaceMcpServers(config),
    catch: (cause) => new AgentLifecycleFailed({ operation: "load DevSpace MCP servers", cause }),
  });
  const managed = yield* Effect.tryPromise({
    try: () => replaceDevSpaceBridge(config),
    catch: (cause) => new AgentLifecycleFailed({ operation: "start DevSpace MCP bridge", cause }),
  });
  const managedNames = new Set([DEVSPACE_G3_SERVER_NAME, DEVSPACE_WORKSPACE_SERVER_NAME]);
  const saved = service.listMcpServers();
  // The launcher owns these connections. Remove stale bridge addresses when a connection is no longer configured.
  for (const existing of saved) {
    const name = existing.name.toLowerCase();
    if (
      managedNames.has(name) &&
      !managed.some((server) => server.name === name) &&
      existing.transport === "http" &&
      /^http:\/\/127\.0\.0\.1:\d+\/(g3code|workspace)\/mcp$/.test(existing.url)
    ) {
      yield* service.removeMcpServer({ mcpServerId: existing.id });
    }
  }
  const configured = [
    ...servers.filter((server) => !managed.some((item) => item.name.toLowerCase() === server.name.toLowerCase())),
    ...managed,
  ];
  for (const server of configured) {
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

const INSTRUCTIONS_START = "<!-- devspace:start -->";
const INSTRUCTIONS_END = "<!-- devspace:end -->";

export function extraWorkspaceFolders(config: DevSpaceConfig): string[] {
  if (!config.workspacesDir) return [];
  const folders = [config.workspacesDir];
  if (config.skillsDir) folders.push(mapVirtualToHost(config.workspacesDir, config.skillsDir));
  if (config.brainDir) folders.push(mapVirtualToHost(config.workspacesDir, config.brainDir));
  return [...new Set(folders)];
}

export function devSpaceInstructions(config: DevSpaceConfig): string {
  const lines = [INSTRUCTIONS_START, "## DevSpace"];
  if (config.workspacesDir) {
    lines.push(
      `The shared workspace folder is ${config.workspacesDir}. Read and edit files there directly for quick changes, using your file tools or the ${DEVSPACE_WORKSPACE_SERVER_NAME} MCP tools. Direct edits do not need G3 Code. Follow symbolic links. Do not copy skills or brain files.`,
    );
  }
  if (config.skillsDir) {
    lines.push(
      `Installed skills live in ${config.skillsDir} as SKILL.md folders. Follow the .agents/skills and .claude/skills symbolic links. Do not copy them.`,
    );
  }
  if (config.brainDir) {
    lines.push(
      `The user's personal brain is ${config.brainDir}, shown as [${config.userName || "username"}]/. Show the latest file in ${config.brainDir}/digests as the morning briefing, the first message of the day. Open Chat: brain-today for that briefing.`,
    );
  }
  if (config.g3) {
    lines.push(
      `Delegate larger coding tasks to G3 Code through the ${DEVSPACE_G3_SERVER_NAME} MCP tools: list_threads, create_thread, create_parallel_threads, send_prompt, and get_thread_status. Use create_parallel_threads for several independent tasks so each thread gets its own git worktree. Avoid editing the same files while a G3 Code thread is working on them.`,
    );
  }
  lines.push(INSTRUCTIONS_END);
  return lines.join("\n");
}

function replaceInstructions(text: string, block: string): string {
  const start = text.indexOf(INSTRUCTIONS_START);
  const end = text.indexOf(INSTRUCTIONS_END);
  if (start >= 0 && end >= start) return text.slice(0, start) + block + text.slice(end + INSTRUCTIONS_END.length);
  return text.trim() ? `${text.trimEnd()}\n\n${block}\n` : `${block}\n`;
}
