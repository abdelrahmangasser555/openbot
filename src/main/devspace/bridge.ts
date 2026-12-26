import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { registerSecretValue } from "@openbot/logging";
import {
  DEVSPACE_G3_SERVER_NAME,
  DEVSPACE_WORKSPACE_SERVER_NAME,
  type DevSpaceConfig,
  type DevSpaceMcpServer,
  gatewayMcpServer,
} from "./config";
import { DEVSPACE_G3_TOOLS, DevSpaceG3Client } from "./g3code";
import { readJsonText } from "./json";
import { DEVSPACE_RELEASE } from "./release";
import { callDevSpaceWorkspaceTool, DEVSPACE_WORKSPACE_TOOLS, toolText } from "./workspace";

const MAX_BODY_BYTES = 2_097_152;

export interface DevSpaceBridge {
  servers: DevSpaceMcpServer[];
  close: () => Promise<void>;
}

function send(response: ServerResponse, status: number, body?: unknown): void {
  if (response.headersSent) return;
  if (body === undefined) {
    response.writeHead(status).end();
    return;
  }
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request body is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function authorized(request: IncomingMessage, token: string): boolean {
  const actual = Buffer.from(request.headers.authorization ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function startDevSpaceBridge(config: DevSpaceConfig): Promise<DevSpaceBridge> {
  const token = randomBytes(32).toString("hex");
  registerSecretValue(token);
  const g3 = config.g3 ? new DevSpaceG3Client(config.g3, config.executionMode) : null;
  let port = 0;

  const server = createServer((request, response) => {
    void (async () => {
      const host = request.headers.host ?? "";
      if (request.headers.origin || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) {
        send(response, 403, { error: "forbidden" });
        return;
      }
      if (!authorized(request, token)) {
        send(response, 401, { error: "unauthorized" });
        return;
      }
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      if (path === "/health" && request.method === "GET") {
        send(response, 200, {
          ok: true,
          appId: DEVSPACE_RELEASE.appId,
          version: DEVSPACE_RELEASE.version,
          executionMode: config.executionMode,
        });
        return;
      }
      const kind =
        path === "/g3code/mcp" && g3
          ? "g3code"
          : path === "/workspace/mcp" && config.workspacesDir
            ? "workspace"
            : null;
      if (!kind) {
        send(response, 404, { error: "not_found" });
        return;
      }
      if (request.method === "DELETE") {
        send(response, 200);
        return;
      }
      if (request.method !== "POST") {
        response.setHeader("allow", "POST, DELETE");
        send(response, 405);
        return;
      }
      let message = null;
      try {
        message = readJsonText(await readBody(request));
      } catch {
        send(response, 413, { error: "invalid_request" });
        return;
      }
      if (message?.jsonrpc !== "2.0" || !isString(message.method)) {
        send(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request." } });
        return;
      }
      if (message.id === undefined) {
        send(response, 202);
        return;
      }
      const id = isString(message.id) || isNumber(message.id) ? message.id : null;
      const params = isDynamicRecord(message.params) ? message.params : {};
      const reply = (result: unknown) => send(response, 200, { jsonrpc: "2.0", id, result });
      switch (message.method) {
        case "initialize": {
          const requested = isString(params.protocolVersion) ? params.protocolVersion : "";
          const supported = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
          reply({
            protocolVersion: supported.includes(requested) ? requested : "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: {
              name: kind === "g3code" ? DEVSPACE_G3_SERVER_NAME : DEVSPACE_WORKSPACE_SERVER_NAME,
              version: DEVSPACE_RELEASE.version,
            },
            instructions:
              kind === "g3code"
                ? "Delegate coding tasks to G3 Code. G3 Code starts only when one of these tools is called."
                : `Read and edit files directly in ${config.workspacesDir}. These tools do not start G3 Code.`,
          });
          return;
        }
        case "ping":
          reply({});
          return;
        case "tools/list":
          reply({ tools: kind === "g3code" ? DEVSPACE_G3_TOOLS : DEVSPACE_WORKSPACE_TOOLS });
          return;
        case "tools/call": {
          const name = isString(params.name) ? params.name : "";
          const args = params.arguments ?? {};
          try {
            if (kind === "g3code" && g3) reply(await g3.call(name, args));
            else reply(await callDevSpaceWorkspaceTool(config.workspacesDir, name, args));
          } catch (error) {
            reply(toolText(error instanceof Error ? error.message : String(error), true));
          }
          return;
        }
        default:
          send(response, 200, {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Method not found." },
          });
      }
    })().catch(() => send(response, 500, { error: "internal_error" }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("DevSpace MCP bridge did not start.");
  }
  port = address.port;
  server.unref();

  const servers: DevSpaceMcpServer[] = [];
  if (g3)
    servers.push({
      ...gatewayMcpServer(`http://127.0.0.1:${port}/g3code/mcp`, token),
      name: DEVSPACE_G3_SERVER_NAME,
    });
  if (config.workspacesDir)
    servers.push({
      ...gatewayMcpServer(`http://127.0.0.1:${port}/workspace/mcp`, token),
      name: DEVSPACE_WORKSPACE_SERVER_NAME,
    });

  let closed = false;
  return {
    servers,
    close: async () => {
      if (closed) return;
      closed = true;
      g3?.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let activeBridge: DevSpaceBridge | null = null;

export async function replaceDevSpaceBridge(config: DevSpaceConfig): Promise<DevSpaceMcpServer[]> {
  await closeDevSpaceBridge();
  if (!config.g3 && !config.workspacesDir) return [];
  activeBridge = await startDevSpaceBridge(config);
  return activeBridge.servers;
}

export async function closeDevSpaceBridge(): Promise<void> {
  const bridge = activeBridge;
  activeBridge = null;
  if (bridge) await bridge.close();
}
