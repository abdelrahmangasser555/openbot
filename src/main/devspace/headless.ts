import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isString } from "@openbot/contracts/runtime-values";
import { fetchOpenBotMcpConfig } from "./app-mcp-config";
import { replaceDevSpaceBridge } from "./bridge";
import {
  DEVSPACE_BOT_NAME,
  DEVSPACE_SETUP_FILE,
  type DevSpaceConfig,
  type DevSpaceMcpServer,
  readDevSpaceConfig,
} from "./config";
import { readJsonText } from "./json";
import { ensureSkillAdapters } from "./launcher";
import { loadDevSpaceMcpServers, toMcpServerConfig } from "./mcp";
import { listDevSpaceSkills } from "./skills-dir";
import { startDevSpaceStatus } from "./status";

export interface DevSpaceHeadlessAgent {
  id: string;
  name: string;
  workspacePath: string;
}

export interface DevSpaceHeadless {
  agent: DevSpaceHeadlessAgent;
  skillCount: number;
  mcpServers: DevSpaceMcpServer[];
  close: () => Promise<void>;
}

interface SetupRecord {
  version: 1;
  agentId: string;
  createdAt: string;
}

function setupPath(userDataPath: string): string {
  return join(userDataPath, DEVSPACE_SETUP_FILE);
}

async function readSetup(userDataPath: string): Promise<SetupRecord | null> {
  const path = setupPath(userDataPath);
  if (!existsSync(path)) return null;
  try {
    const parsed = readJsonText(await readFile(path, "utf8"));
    if (parsed?.version !== 1 || !isString(parsed.agentId) || !isString(parsed.createdAt)) return null;
    return { version: 1, agentId: parsed.agentId, createdAt: parsed.createdAt };
  } catch {
    return null;
  }
}

async function writeSetup(userDataPath: string, agentId: string): Promise<SetupRecord> {
  const record: SetupRecord = { version: 1, agentId, createdAt: new Date().toISOString() };
  await writeFile(setupPath(userDataPath), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  return record;
}

export function headlessAgentWorkspace(home: string): string {
  return join(home, "OpenBot", "Agents", DEVSPACE_BOT_NAME);
}

export async function startDevSpaceHeadless(options: {
  config?: DevSpaceConfig | null;
  userDataPath: string;
  home: string;
  environment?: NodeJS.ProcessEnv;
}): Promise<DevSpaceHeadless | null> {
  const environment = options.environment ?? process.env;
  const config = options.config === undefined ? readDevSpaceConfig(environment) : options.config;
  if (!config) return null;
  const workspacePath = headlessAgentWorkspace(options.home);
  await mkdir(workspacePath, { recursive: true });
  await mkdir(options.userDataPath, { recursive: true });
  if (config.workspacesDir) {
    await mkdir(config.workspacesDir, { recursive: true });
    await ensureSkillAdapters({
      agentWorkspace: workspacePath,
      skillsDir: config.skillsDir,
      brainDir: config.brainDir,
      hostRoot: config.workspacesDir,
      environment,
    });
  }
  const skills = config.workspacesDir
    ? await listDevSpaceSkills(config.workspacesDir, config.skillsDir, environment)
    : [];
  const loaded = await loadDevSpaceMcpServers(config);
  const appMcp = await fetchOpenBotMcpConfig({ config, environment });
  const gatewayServers = appMcp?.servers ?? [];
  const bridge = await replaceDevSpaceBridge(config);
  const takenNames = new Set([
    ...gatewayServers.map((item) => item.name.toLowerCase()),
    ...bridge.map((item) => item.name.toLowerCase()),
  ]);
  const mcpServers = [
    ...loaded.filter((server) => !takenNames.has(server.name.toLowerCase())),
    ...gatewayServers,
    ...bridge,
  ];
  await writeFile(
    join(options.userDataPath, "devspace-mcp-v1.json"),
    `${JSON.stringify(
      {
        servers: mcpServers.map((server, index) => toMcpServerConfig(server, `mcp_${index}`)),
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  const existing = await readSetup(options.userDataPath);
  const record = existing ?? (await writeSetup(options.userDataPath, `agt_${randomUUID()}`));
  const stopStatus = startDevSpaceStatus({
    userDataPath: options.userDataPath,
    ready: () => true,
    inUse: () => false,
    agentCount: () => 1,
    nextRoutineDueAt: () => null,
    onError: () => undefined,
  });
  return {
    agent: { id: record.agentId, name: DEVSPACE_BOT_NAME, workspacePath },
    skillCount: skills.length,
    mcpServers,
    close: async () => {
      stopStatus();
    },
  };
}
