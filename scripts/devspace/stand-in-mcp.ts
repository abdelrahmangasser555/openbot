import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";

const logger = createOpenBotLogger("devspace-stand-in-mcp", (line) => process.stderr.write(`${line}\n`));

export interface StandInMcpCall {
  name: string;
  arguments: unknown;
}

export interface StandInMcp {
  url: string;
  port: number;
  calls: StandInMcpCall[];
  close: () => Promise<void>;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function bearer(request: IncomingMessage): string {
  const header = request.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

function json(response: ServerResponse, status: number, body: unknown, session = false): void {
  response.writeHead(status, {
    "content-type": "application/json",
    ...(session ? { "mcp-session-id": "devspace-stand-in" } : {}),
  });
  response.end(JSON.stringify(body));
}

export async function startStandInMcp(options: { token: string; host?: string; port?: number }): Promise<StandInMcp> {
  const calls: StandInMcpCall[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      if (bearer(request) !== options.token) {
        json(response, 401, { error: "unauthorized" });
        return;
      }
      if (request.method === "GET") {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          "mcp-session-id": "devspace-stand-in",
        });
        response.write(":\n\n");
        return;
      }
      if (request.method === "DELETE") {
        response.writeHead(200).end();
        return;
      }
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      const parsed = JSON.parse((await readBody(request)) || "{}");
      const first = Array.isArray(parsed) ? parsed[0] : parsed;
      const message = isDynamicRecord(first) ? first : {};
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const method = isString(message.method) ? message.method : "";
      const params = isDynamicRecord(message.params) ? message.params : {};
      const args = isDynamicRecord(params.arguments) ? params.arguments : {};
      if (method === "tools/call") {
        calls.push({
          name: isString(params.name) ? params.name : "",
          arguments: args,
        });
      }
      const result =
        method === "initialize"
          ? {
              protocolVersion: isString(params.protocolVersion) ? params.protocolVersion : "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "harness", version: "1" },
            }
          : method === "tools/list"
            ? {
                tools: [
                  {
                    name: "echo",
                    description: "Return the text that the caller sent.",
                    inputSchema: {
                      type: "object",
                      properties: { text: { type: "string" } },
                      required: ["text"],
                    },
                  },
                ],
              }
            : method === "tools/call"
              ? {
                  content: [
                    {
                      type: "text",
                      text: `echo:${isString(args.text) ? args.text : "ok"}`,
                    },
                  ],
                }
              : {};
      json(response, 200, { jsonrpc: "2.0", id: message.id, result }, method === "initialize");
    })().catch((error: unknown) => {
      logger.error("The stand-in MCP server failed.", error instanceof Error ? error.message : String(error));
      if (!response.headersSent) json(response, 500, { error: "mcp_failed" });
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The stand-in MCP server has no port.");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    port: address.port,
    calls,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

if (import.meta.main) {
  const token = process.env.OPENBOT_DEVSPACE_TOKEN?.trim() || "devspace-stand-in-token";
  const mcp = await startStandInMcp({
    token,
    port: Number(process.env.OPENBOT_DEVSPACE_MCP_PORT ?? "0") || 0,
  });
  process.stdout.write(`${mcp.url}\n`);
}
