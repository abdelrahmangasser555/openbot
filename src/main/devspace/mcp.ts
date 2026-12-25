import { readFile } from "node:fs/promises";
import type { McpServerConfig } from "@openbot/contracts/ipc";
import {
  type DevSpaceConfig,
  type DevSpaceMcpServer,
  decodeDevSpaceMcpConfig,
  gatewayMcpServer,
  withDevSpaceToken,
} from "./config";
import { readJsonValue } from "./json";

export function toMcpServerConfig(server: DevSpaceMcpServer, id: string): McpServerConfig {
  return {
    id,
    name: server.name,
    transport: server.transport,
    enabled: server.enabled,
    command: server.command,
    args: server.args,
    env: server.env,
    envPassthrough: server.envPassthrough,
    workingDirectory: server.workingDirectory,
    url: server.url,
    headers: server.headers,
  };
}

export async function loadDevSpaceMcpServers(config: DevSpaceConfig): Promise<DevSpaceMcpServer[]> {
  const loaded: DevSpaceMcpServer[] = [];
  if (config.mcpConfigPath) {
    const parsed = readJsonValue(await readFile(config.mcpConfigPath, "utf8"));
    loaded.push(...decodeDevSpaceMcpConfig(parsed).map((server) => withDevSpaceToken(server, config.token)));
  }
  if (config.mcpGateway) loaded.push(gatewayMcpServer(config.mcpGateway, config.token));
  const seen = new Set<string>();
  return loaded.filter((server) => {
    const key = server.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
