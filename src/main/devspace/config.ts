import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { registerSecretValue } from "@openbot/logging";
import { devSpaceEnabled } from "./enabled";

export const DEVSPACE_BOT_NAME = "Assistant";
export const DEVSPACE_BOT_TITLE = "DevSpace";
export const DEVSPACE_BOT_DESCRIPTION = "The ready-made bot on this DevSpace machine.";
export const DEVSPACE_BOT_AVATAR_SEED = "devspace-assistant";
export const DEVSPACE_BOT_MODEL = "claude-sonnet-5-5";
export const DEVSPACE_SETUP_FILE = "devspace-setup-v1.json";
export const DEVSPACE_STATUS_FILE = "devspace-status-v1.json";
export const DEVSPACE_MCP_SERVER_NAME = "harness";

export interface DevSpaceMcpKeyValue {
  key: string;
  value: string;
}

export interface DevSpaceMcpServer {
  name: string;
  transport: "stdio" | "http";
  enabled: boolean;
  command: string;
  args: string[];
  env: DevSpaceMcpKeyValue[];
  envPassthrough: string[];
  workingDirectory: string;
  url: string;
  headers: DevSpaceMcpKeyValue[];
  internal: boolean;
}

export interface DevSpaceConfig {
  token: string;
  proxyBase: string;
  mcpGateway: string;
  mcpConfigPath: string;
  statusPath: string;
  dataRoot: string;
}

function trimmed(value: string | undefined): string {
  return value?.trim() ?? "";
}

function stripSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function httpOrigin(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function requireHttpUrl(value: string, name: string): string {
  const trimmedValue = value.trim();
  if (!trimmedValue) throw new Error(`${name} is missing.`);
  if (!isHttpUrl(trimmedValue)) throw new Error(`${name} must be an http:// or https:// URL.`);
  return stripSlash(trimmedValue);
}

export function readDevSpaceConfig(environment: NodeJS.ProcessEnv = process.env): DevSpaceConfig | null {
  if (!devSpaceEnabled(environment)) return null;
  const token = trimmed(environment.OPENBOT_DEVSPACE_TOKEN);
  if (!token) throw new Error("OPENBOT_DEVSPACE_TOKEN is missing.");
  registerSecretValue(token);
  const proxyBase = requireHttpUrl(trimmed(environment.OPENBOT_DEVSPACE_PROXY_BASE), "OPENBOT_DEVSPACE_PROXY_BASE");
  const mcpGatewayRaw = trimmed(environment.OPENBOT_DEVSPACE_MCP_GATEWAY);
  const mcpGateway = mcpGatewayRaw ? requireHttpUrl(mcpGatewayRaw, "OPENBOT_DEVSPACE_MCP_GATEWAY") : "";
  return {
    token,
    proxyBase,
    mcpGateway,
    mcpConfigPath: trimmed(environment.OPENBOT_DEVSPACE_MCP_CONFIG),
    statusPath: trimmed(environment.OPENBOT_DEVSPACE_STATUS_FILE),
    dataRoot: trimmed(environment.OPENBOT_DEVSPACE_DATA),
  };
}

export function ownedMcpOrigins(config: DevSpaceConfig): string[] {
  const origin = config.mcpGateway ? httpOrigin(config.mcpGateway) : null;
  return origin ? [origin] : [];
}

export function claudeProxyBase(proxyBase: string): string {
  return `${stripSlash(proxyBase)}/anthropic`;
}

export function codexProxyBase(proxyBase: string): string {
  return `${stripSlash(proxyBase)}/codex/v1`;
}

function isKeyValue(value: unknown): value is DevSpaceMcpKeyValue {
  return isDynamicRecord(value) && isString(value.key) && isString(value.value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}

function keyValueList(value: unknown): DevSpaceMcpKeyValue[] {
  return Array.isArray(value) ? value.filter(isKeyValue) : [];
}

export function decodeDevSpaceMcpServer(value: unknown): DevSpaceMcpServer | null {
  if (!isDynamicRecord(value) || !isString(value.name) || !value.name.trim()) return null;
  const transport = value.transport === "stdio" ? "stdio" : value.transport === "http" ? "http" : null;
  if (!transport) return null;
  return {
    name: value.name.trim(),
    transport,
    enabled: value.enabled !== false,
    command: isString(value.command) ? value.command : "",
    args: stringList(value.args),
    env: keyValueList(value.env),
    envPassthrough: stringList(value.envPassthrough),
    workingDirectory: isString(value.workingDirectory) ? value.workingDirectory : "",
    url: isString(value.url) ? value.url : "",
    headers: keyValueList(value.headers),
    internal: value.internal === true,
  };
}

export function decodeDevSpaceMcpConfig(value: unknown): DevSpaceMcpServer[] {
  if (Array.isArray(value)) return value.flatMap((item) => decodeDevSpaceMcpServer(item) ?? []);
  if (isDynamicRecord(value) && Array.isArray(value.servers))
    return value.servers.flatMap((item) => decodeDevSpaceMcpServer(item) ?? []);
  const single = decodeDevSpaceMcpServer(value);
  return single ? [single] : [];
}

export function gatewayMcpServer(url: string, token: string): DevSpaceMcpServer {
  return {
    name: DEVSPACE_MCP_SERVER_NAME,
    transport: "http",
    enabled: true,
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url,
    headers: token ? [{ key: "Authorization", value: `Bearer ${token}` }] : [],
    internal: true,
  };
}

export function withDevSpaceToken(
  server: DevSpaceMcpServer,
  token: string,
  ownedOrigins: readonly string[],
): DevSpaceMcpServer {
  if (!token || server.transport !== "http") return server;
  if (server.headers.some((header) => header.key.toLowerCase() === "authorization")) return server;
  const origin = httpOrigin(server.url);
  const owned = server.internal || (origin !== null && ownedOrigins.includes(origin));
  if (!owned) return server;
  return { ...server, headers: [...server.headers, { key: "Authorization", value: `Bearer ${token}` }] };
}

export function requireMcpHttpUrl(server: DevSpaceMcpServer): void {
  if (server.transport !== "http") return;
  requireHttpUrl(server.url, `MCP server ${server.name} URL`);
}
