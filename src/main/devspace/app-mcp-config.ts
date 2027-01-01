import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { registerSecretValue } from "@openbot/logging";
import type { DevSpaceConfig, DevSpaceMcpServer } from "./config";

export interface AppMcpServerSpec {
  name: string;
  transport?: string;
  url: string;
  headers?: Record<string, string>;
}

export interface AppMcpConfigResponse {
  appId: string;
  gatewayUrl: string;
  token: string;
  tokenEnv?: string;
  skillsDir?: string;
  openbot?: {
    servers?: AppMcpServerSpec[];
  };
}

export interface LoadedAppMcpConfig {
  gatewayUrl: string;
  token: string;
  servers: DevSpaceMcpServer[];
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function replaceOrigin(url: string, overrideOrigin: string): string | null {
  try {
    const parsed = new URL(url);
    const target = new URL(overrideOrigin);
    parsed.protocol = target.protocol;
    parsed.host = target.host;
    return parsed.toString();
  } catch {
    return null;
  }
}

function makeGatewayServer(name: string, url: string, appToken: string): DevSpaceMcpServer {
  return {
    name,
    transport: "http",
    enabled: true,
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url,
    headers: [{ key: "Authorization", value: `Bearer ${appToken}` }],
    internal: true,
  };
}

export async function fetchOpenBotMcpConfig(options: {
  config: DevSpaceConfig;
  environment?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<LoadedAppMcpConfig | null> {
  const { config } = options;
  const environment = options.environment ?? process.env;
  const fetchFn = options.fetchImpl ?? fetch;
  const apiUrl = config.apiUrl?.replace(/\/+$/u, "");
  const authToken = config.token || environment.DEVSPACE_TOKEN?.trim() || "";
  if (!apiUrl || !authToken) return null;

  let response: Response;
  try {
    response = await fetchFn(`${apiUrl}/v1/apps/openbot/mcp-config`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${authToken}`,
        accept: "application/json",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  if (!isDynamicRecord(body) || !isString(body.gatewayUrl) || !isString(body.token) || !body.token.trim()) {
    return null;
  }

  const appToken = body.token.trim();
  registerSecretValue(appToken);

  // Honor OPENBOT_DEVSPACE_MCP_GATEWAY as an override of gatewayUrl when the launcher sets it.
  const overrideGateway = environment.OPENBOT_DEVSPACE_MCP_GATEWAY?.trim() || "";
  const effectiveGatewayUrl = overrideGateway || body.gatewayUrl.trim();
  const gatewayOrigin = originOf(effectiveGatewayUrl);
  const responseGatewayOrigin = originOf(body.gatewayUrl.trim());
  if (!gatewayOrigin || !responseGatewayOrigin) return null;

  const openbotSection = isDynamicRecord(body.openbot) ? body.openbot : null;
  const rawServers = openbotSection && Array.isArray(openbotSection.servers) ? openbotSection.servers : [];

  const servers: DevSpaceMcpServer[] = [];
  for (const item of rawServers) {
    if (!isDynamicRecord(item) || !isString(item.name) || !isString(item.url)) continue;
    const itemOrigin = originOf(item.url);
    // Strict app-contract security rule: never register third-party URLs or send the DevSpace token off-gateway.
    if (!itemOrigin || (itemOrigin !== responseGatewayOrigin && itemOrigin !== gatewayOrigin)) continue;
    const resolvedUrl = overrideGateway ? replaceOrigin(item.url, gatewayOrigin) : item.url;
    if (!resolvedUrl) continue;
    servers.push(makeGatewayServer(item.name.trim(), resolvedUrl, appToken));
  }

  if (servers.length === 0) {
    servers.push(makeGatewayServer("devspace", effectiveGatewayUrl, appToken));
  }

  return {
    gatewayUrl: effectiveGatewayUrl,
    token: appToken,
    servers,
  };
}
