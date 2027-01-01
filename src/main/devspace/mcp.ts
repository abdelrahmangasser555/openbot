import { readFile } from "node:fs/promises";
import type { McpServerConfig } from "@openbot/contracts/ipc";
import {
  type DevSpaceConfig,
  type DevSpaceMcpServer,
  decodeDevSpaceMcpConfig,
  gatewayMcpServer,
  httpOrigin,
  ownedMcpOrigins,
  requireMcpHttpUrl,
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

const TOKEN_PLACEHOLDERS = new Set(
  ["DEVSPACE_TOKEN", "env:DEVSPACE_TOKEN", "OPENBOT_DEVSPACE_TOKEN", "env:OPENBOT_DEVSPACE_TOKEN"].map(
    (name) => `Bearer ${"$"}{${name}}`,
  ),
);

function resolvePlaceholders(
  server: DevSpaceMcpServer,
  config: DevSpaceConfig,
  owned: readonly string[],
): DevSpaceMcpServer {
  const origin = httpOrigin(server.url);
  const trusted = server.transport === "http" && (server.internal || (origin !== null && owned.includes(origin)));
  const headers = server.headers.flatMap((header) => {
    if (header.key.toLowerCase() !== "authorization" || !TOKEN_PLACEHOLDERS.has(header.value)) return [header];
    const lasting = config.token.startsWith("dsh_") ? "" : config.token;
    if (!trusted || !lasting) throw new Error(`MCP server ${server.name} cannot use the DevSpace token placeholder.`);
    return [{ key: header.key, value: `Bearer ${lasting}` }];
  });
  return { ...server, headers };
}

export async function loadDevSpaceMcpServers(config: DevSpaceConfig): Promise<DevSpaceMcpServer[]> {
  const loaded: DevSpaceMcpServer[] = [];
  const owned = ownedMcpOrigins(config);
  if (config.mcpConfigPath) {
    const parsed = readJsonValue(await readFile(config.mcpConfigPath, "utf8"));
    loaded.push(
      ...decodeDevSpaceMcpConfig(parsed).map((server) => {
        requireMcpHttpUrl(server);
        return resolvePlaceholders(
          withDevSpaceToken(server, config.token.startsWith("dsh_") ? "" : config.token, owned),
          config,
          owned,
        );
      }),
    );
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
