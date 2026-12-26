import { createServer } from "node:http";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { DEVSPACE_G3_TOOLS } from "../../src/main/devspace/g3code";
import { readJsonText } from "../../src/main/devspace/json";

export interface StandInG3Call {
  name: string;
  arguments: DynamicRecord;
}

export async function startStandInG3Code(options: { token: string; asleep?: boolean; sse?: boolean; port?: number }) {
  let awake = options.asleep !== true;
  let wakes = 0;
  let requests = 0;
  let unauthorized = 0;
  const calls: StandInG3Call[] = [];
  const threads: { id: string; project: string; worktree: boolean; status: string }[] = [];

  const server = createServer((request, response) => {
    void (async () => {
      requests += 1;
      const send = (status: number, body: unknown, initialize = false) => {
        const headers = initialize ? { "mcp-session-id": "g3-stand-in-session" } : {};
        if (options.sse) {
          response.writeHead(status, { "content-type": "text/event-stream", ...headers });
          response.end(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
        } else {
          response.writeHead(status, { "content-type": "application/json", ...headers });
          response.end(JSON.stringify(body));
        }
      };
      if (request.headers.authorization !== `Bearer ${options.token}`) {
        unauthorized += 1;
        response.writeHead(401).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      if (request.url === "/wake" && request.method === "POST") {
        wakes += 1;
        awake = true;
        send(200, { awake: true });
        return;
      }
      if (!awake) {
        response.writeHead(503).end();
        return;
      }
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      const message = readJsonText(Buffer.concat(chunks).toString("utf8"));
      if (!message) {
        response.writeHead(400).end();
        return;
      }
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const params = isDynamicRecord(message.params) ? message.params : {};
      let result: unknown = {};
      if (message.method === "initialize") {
        result = {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "g3code-stand-in", version: "1" },
        };
      } else if (message.method === "tools/list") {
        result = { tools: DEVSPACE_G3_TOOLS.filter((tool) => tool.name !== "create_parallel_threads") };
      } else if (message.method === "tools/call") {
        const name = isString(params.name) ? params.name : "";
        const args = isDynamicRecord(params.arguments) ? { ...params.arguments } : {};
        calls.push({ name, arguments: args });
        let value: unknown;
        if (name === "create_thread") {
          const thread = {
            id: `thread-${threads.length + 1}`,
            project: isString(args.project) ? args.project : "",
            worktree: args.worktree !== false,
            status: "running",
          };
          threads.push(thread);
          value = thread;
        } else if (name === "list_threads") value = { threads };
        else if (name === "send_prompt") value = { threadId: args.threadId, queued: true };
        else if (name === "get_thread_status")
          value = threads.find((thread) => thread.id === args.threadId) ?? { error: "not_found" };
        else {
          send(200, { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Unknown tool" } });
          return;
        }
        result = { content: [{ type: "text", text: JSON.stringify(value) }] };
      }
      send(200, { jsonrpc: "2.0", id: message.id, result }, message.method === "initialize");
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The G3 Code stand-in has no port.");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    url: `${baseUrl}/mcp`,
    wakeUrl: `${baseUrl}/wake`,
    calls,
    threads,
    get wakes() {
      return wakes;
    },
    get requests() {
      return requests;
    },
    get unauthorized() {
      return unauthorized;
    },
    sleep() {
      awake = false;
    },
    wake() {
      awake = true;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
