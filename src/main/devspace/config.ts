import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, resolve } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { registerSecretValue } from "@openbot/logging";
import { devSpaceEnabled } from "./enabled";
import { readJsonText } from "./json";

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

export type DevSpaceExecutionMode = "remote" | "local";

export interface DevSpaceG3Config {
  url: string;
  token: string;
  wakeUrl: string;
  wakeTimeoutMs: number;
}

export interface DevSpaceConfig {
  executionMode: DevSpaceExecutionMode;
  subscription: "pooled" | "personal";
  subscriptionLocked: boolean;
  token: string;
  proxyBase: string;
  mcpGateway: string;
  mcpConfigPath: string;
  statusPath: string;
  dataRoot: string;
  workspacesDir: string;
  workspaceRoot: string;
  skillsDir: string;
  brainDir: string;
  tokenFile: string;
  userName: string;
  apiUrl: string;
  userHome: string;
  g3: DevSpaceG3Config | null;
  localProvider: "claude" | "codex";
  localModel: string;
  expectedVersion: string;
}

export const DEVSPACE_G3_SERVER_NAME = "g3code";
export const DEVSPACE_WORKSPACE_SERVER_NAME = "devspace_workspace";
export const DEVSPACE_LOCAL_G3_URL = "http://127.0.0.1:3103/mcp";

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

function safeUrl(value: string, name: string): string {
  const result = requireHttpUrl(value, name);
  const parsed = new URL(result);
  if (parsed.username || parsed.password || parsed.hash)
    throw new Error(`${name} must not contain credentials or a fragment.`);
  return result;
}

export function isLoopbackUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname;
    return host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

const CONFIG_FILE_KEYS = {
  executionMode: "DEVSPACE_EXECUTION_MODE",
  aiProxyUrl: "DEVSPACE_AI_PROXY_URL",
  mcpGateway: "DEVSPACE_MCP_GATEWAY_URL",
  mcpConfig: "DEVSPACE_MCP_CONFIG",
  workspacesDir: "DEVSPACE_WORKSPACES_DIR",
  g3CodeMcpUrl: "DEVSPACE_G3CODE_MCP_URL",
  g3CodeWakeUrl: "DEVSPACE_G3CODE_WAKE_URL",
  g3CodeWakeTimeoutMs: "DEVSPACE_G3CODE_WAKE_TIMEOUT_MS",
  apiUrl: "DEVSPACE_API_URL",
  localProvider: "DEVSPACE_LOCAL_PROVIDER",
  localModel: "DEVSPACE_LOCAL_MODEL",
} as const;

/** Environment variables override the optional non-secret JSON configuration file. */
export function devSpaceEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const file = trimmed(environment.DEVSPACE_OPENBOT_CONFIG);
  if (!file) return environment;
  let parsed = null;
  try {
    parsed = readJsonText(readFileSync(file, "utf8"));
  } catch {
    throw new Error("DEVSPACE_OPENBOT_CONFIG could not be read.");
  }
  if (!parsed) throw new Error("DEVSPACE_OPENBOT_CONFIG must contain a JSON object.");
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(parsed)) {
    const entry = Object.entries(CONFIG_FILE_KEYS).find(([name]) => name === key);
    if (!entry) throw new Error(`DEVSPACE_OPENBOT_CONFIG has an unknown setting: ${key}.`);
    if (!isString(value) && typeof value !== "number")
      throw new Error(`DEVSPACE_OPENBOT_CONFIG setting ${key} must be a string or number.`);
    result[entry[1]] = String(value);
  }
  // An explicit legacy environment variable also overrides the file's corresponding value.
  const legacy: ReadonlyArray<readonly [string, string]> = [
    ["DEVSPACE_AI_PROXY_URL", "OPENBOT_DEVSPACE_PROXY_BASE"],
    ["DEVSPACE_MCP_GATEWAY_URL", "OPENBOT_DEVSPACE_MCP_GATEWAY"],
    ["DEVSPACE_MCP_CONFIG", "OPENBOT_DEVSPACE_MCP_CONFIG"],
  ];
  for (const [primary, old] of legacy) {
    if (trimmed(environment[old]) && !trimmed(environment[primary])) delete result[primary];
  }
  for (const [key, value] of Object.entries(environment)) {
    if (value !== undefined && (value.trim() !== "" || result[key] === undefined)) result[key] = value;
  }
  return result;
}

function alias(environment: NodeJS.ProcessEnv, names: readonly string[]): { value: string; name: string } {
  let value = "";
  let name = names[0] ?? "";
  for (const candidate of names) {
    const current = trimmed(environment[candidate]);
    if (!current) continue;
    if (value && stripSlash(value) !== stripSlash(current))
      throw new Error(`${name} and ${candidate} are both set and do not match.`);
    if (!value) {
      value = current;
      name = candidate;
    }
  }
  return { value, name };
}

function secret(value: string, name: string): string {
  if (/[\r\n]/.test(value)) throw new Error(`${name} must be a single token.`);
  if (value) registerSecretValue(value);
  return value;
}

function absoluteDirectory(value: string, name: string): string {
  if (!isAbsolute(value)) throw new Error(`${name} must be an absolute path.`);
  const result = resolve(value);
  if (parse(result).root === result) throw new Error(`${name} must not be the filesystem root.`);
  return result;
}

export function readDevSpaceConfig(input: NodeJS.ProcessEnv = process.env): DevSpaceConfig | null {
  if (!devSpaceEnabled(input)) return null;
  const environment = devSpaceEnvironment(input);
  const modeRaw = trimmed(environment.DEVSPACE_EXECUTION_MODE);
  const subscriptionRaw = trimmed(environment.DEVSPACE_SUBSCRIPTION_MODE);
  if (modeRaw && modeRaw !== "remote" && modeRaw !== "local")
    throw new Error("DEVSPACE_EXECUTION_MODE must be remote or local.");
  if (subscriptionRaw && subscriptionRaw !== "pooled" && subscriptionRaw !== "personal")
    throw new Error("DEVSPACE_SUBSCRIPTION_MODE must be pooled or personal.");
  const fromSubscription = subscriptionRaw === "personal" ? "local" : subscriptionRaw === "pooled" ? "remote" : "";
  if (modeRaw && fromSubscription && modeRaw !== fromSubscription)
    throw new Error("DEVSPACE_EXECUTION_MODE and DEVSPACE_SUBSCRIPTION_MODE do not match.");
  const executionMode: DevSpaceExecutionMode = (modeRaw || fromSubscription) === "local" ? "local" : "remote";
  const local = executionMode === "local";

  const tokenSetting = alias(environment, ["DEVSPACE_TOKEN", "OPENBOT_DEVSPACE_TOKEN"]);
  const token = secret(tokenSetting.value, tokenSetting.name);
  const tokenFile = trimmed(environment.DEVSPACE_TOKEN_FILE);
  if (!token && !local && !tokenFile) throw new Error("OPENBOT_DEVSPACE_TOKEN is missing.");

  let proxyBase = "";
  if (!local) {
    const proxy = alias(environment, ["DEVSPACE_AI_PROXY_URL", "OPENBOT_DEVSPACE_PROXY_BASE"]);
    if (!proxy.value && !modeRaw && !subscriptionRaw) proxy.name = "OPENBOT_DEVSPACE_PROXY_BASE";
    proxyBase =
      proxy.name === "DEVSPACE_AI_PROXY_URL"
        ? safeUrl(proxy.value, proxy.name)
        : requireHttpUrl(proxy.value, proxy.name);
  }

  const gateway = alias(environment, ["DEVSPACE_MCP_GATEWAY_URL", "OPENBOT_DEVSPACE_MCP_GATEWAY", "MCP_GATEWAY_URL"]);
  const mcpGateway = gateway.value ? requireHttpUrl(gateway.value, gateway.name) : "";
  const mcpConfig = alias(environment, ["DEVSPACE_MCP_CONFIG", "OPENBOT_DEVSPACE_MCP_CONFIG"]);

  const dataRoot = trimmed(environment.OPENBOT_DEVSPACE_DATA);
  const userHome = trimmed(environment.DEVSPACE_USER_HOME) || homedir();
  if (!isAbsolute(userHome)) throw new Error("DEVSPACE_USER_HOME must be an absolute path.");

  const workspaceRaw = trimmed(environment.DEVSPACE_WORKSPACES_DIR);
  let workspacesDir = "";
  if (workspaceRaw) workspacesDir = absoluteDirectory(workspaceRaw, "DEVSPACE_WORKSPACES_DIR");
  else if (local) workspacesDir = join(userHome, "DevSpace", "workspaces");
  else if (modeRaw || subscriptionRaw) workspacesDir = "/workspaces";

  const workspaceRoot =
    trimmed(environment.DEVSPACE_WORKSPACE_ROOT) || trimmed(environment.WORKSPACE_ROOT) || "/workspaces";
  const skillsDir =
    trimmed(environment.DEVSPACE_SKILLS_DIR) || (workspacesDir ? join(workspaceRoot, ".devspace", "skills") : "");
  const brainDir =
    trimmed(environment.DEVSPACE_BRAIN_DIR) || (workspacesDir ? join(workspaceRoot, ".devspace", "brain") : "");
  const userName = trimmed(environment.DEVSPACE_USER_NAME);

  const apiRaw = trimmed(environment.DEVSPACE_API_URL);
  const apiUrl = apiRaw ? safeUrl(apiRaw, "DEVSPACE_API_URL") : "";
  const g3Raw = trimmed(environment.DEVSPACE_G3CODE_MCP_URL);
  const g3Enabled = trimmed(environment.DEVSPACE_G3CODE_ENABLED);
  if (g3Enabled && g3Enabled !== "0" && g3Enabled !== "1") throw new Error("DEVSPACE_G3CODE_ENABLED must be 0 or 1.");

  let g3Url = "";
  if (g3Enabled !== "0") {
    if (g3Raw) g3Url = safeUrl(g3Raw, "DEVSPACE_G3CODE_MCP_URL");
    else if (local) g3Url = DEVSPACE_LOCAL_G3_URL;
    else if (apiUrl) g3Url = `${apiUrl}/v1/devbox/apps/g3-code/mcp`;
  }
  if (local && g3Url && !isLoopbackUrl(g3Url))
    throw new Error("DEVSPACE_G3CODE_MCP_URL must be a loopback URL for the local G3 Code sidecar.");

  const dedicated = alias(environment, ["DEVSPACE_G3CODE_MCP_TOKEN", "DEVSPACE_MCP_TOKEN"]);
  const dedicatedToken = secret(dedicated.value, dedicated.name);
  const lastingToken = token.startsWith("dsh_") ? "" : token;
  const g3Token = dedicatedToken || (!local ? lastingToken : "");

  const wakeRaw = trimmed(environment.DEVSPACE_G3CODE_WAKE_URL);
  let wakeUrl = "";
  if (!local && g3Url) {
    if (wakeRaw) wakeUrl = safeUrl(wakeRaw, "DEVSPACE_G3CODE_WAKE_URL");
    else if (!g3Raw && apiUrl) wakeUrl = `${apiUrl}/v1/devbox/apps/g3-code/wake`;
  }

  const timeoutRaw = trimmed(environment.DEVSPACE_G3CODE_WAKE_TIMEOUT_MS);
  const wakeTimeoutMs = timeoutRaw ? Number(timeoutRaw) : 60_000;
  if (!Number.isInteger(wakeTimeoutMs) || wakeTimeoutMs < 100 || wakeTimeoutMs > 300_000)
    throw new Error("DEVSPACE_G3CODE_WAKE_TIMEOUT_MS must be an integer from 100 to 300000.");

  let g3: DevSpaceG3Config | null = null;
  if (g3Url) {
    if (g3Token) g3 = { url: g3Url, token: g3Token, wakeUrl, wakeTimeoutMs };
    else if (g3Raw || g3Enabled === "1" || (!local && lastingToken))
      throw new Error(
        local
          ? "DEVSPACE_G3CODE_MCP_TOKEN is missing for the local G3 Code sidecar."
          : "DEVSPACE_G3CODE_MCP_TOKEN or DEVSPACE_TOKEN is missing.",
      );
  }

  const localProviderRaw = local ? trimmed(environment.DEVSPACE_LOCAL_PROVIDER) : "";
  if (localProviderRaw && localProviderRaw !== "claude" && localProviderRaw !== "codex")
    throw new Error("DEVSPACE_LOCAL_PROVIDER must be claude or codex.");
  const localProvider = localProviderRaw === "codex" ? "codex" : "claude";
  const localModel = local ? trimmed(environment.DEVSPACE_LOCAL_MODEL) : "";
  if (localProvider === "codex" && !localModel)
    throw new Error("DEVSPACE_LOCAL_MODEL is required when DEVSPACE_LOCAL_PROVIDER is codex.");

  return {
    executionMode,
    subscription: local ? "personal" : "pooled",
    subscriptionLocked: !local,
    token,
    proxyBase,
    mcpGateway,
    mcpConfigPath: mcpConfig.value,
    statusPath: trimmed(environment.OPENBOT_DEVSPACE_STATUS_FILE),
    dataRoot,
    workspacesDir,
    workspaceRoot,
    skillsDir,
    brainDir,
    tokenFile,
    userName,
    apiUrl,
    userHome,
    g3,
    localProvider,
    localModel,
    expectedVersion: trimmed(environment.DEVSPACE_EXPECTED_VERSION),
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
  const transport =
    value.transport === "stdio"
      ? "stdio"
      : value.transport === "http" || value.transport === "streamable-http"
        ? "http"
        : null;
  if (!transport) return null;
  const headers = isDynamicRecord(value.headers)
    ? Object.entries(value.headers).flatMap(([key, item]) => (isString(item) ? [{ key, value: item }] : []))
    : keyValueList(value.headers);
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
    headers,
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
  const lasting = token.startsWith("dsh_") ? "" : token;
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
    headers: lasting ? [{ key: "Authorization", value: `Bearer ${lasting}` }] : [],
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
