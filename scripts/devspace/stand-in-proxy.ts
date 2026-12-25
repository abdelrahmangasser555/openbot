import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";

const logger = createOpenBotLogger("devspace-stand-in-proxy", (line) => process.stderr.write(`${line}\n`));
const NL = String.fromCharCode(10);

export interface StandInProxyOptions {
  token: string;
  host?: string;
  port?: number;
  exhausted?: boolean;
  mcpToolName?: string;
}

export interface StandInProxyRequest {
  path: string;
  authorization: string;
  tools: string[];
  lastUser: string;
  stream: boolean;
}

export interface StandInProxy {
  baseUrl: string;
  port: number;
  requests: StandInProxyRequest[];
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

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function sse(response: ServerResponse, events: { type: string; data: unknown }[]): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    events.map((event) => `event: ${event.type}${NL}data: ${JSON.stringify(event.data)}${NL}${NL}`).join(""),
  );
}

function parseBody(text: string): DynamicRecord {
  try {
    const parsed = JSON.parse(text || "{}");
    return isDynamicRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => (isDynamicRecord(block) && isString(block.text) ? block.text : "")).join("\n");
}

function lastUserText(body: DynamicRecord): string {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isDynamicRecord(message) && message.role === "user") return contentText(message.content);
  }
  return "";
}

function conversationText(body: DynamicRecord): string {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return messages.map((message) => (isDynamicRecord(message) ? contentText(message.content) : "")).join("\n");
}

function harnessToolName(body: DynamicRecord): string | null {
  return toolNames(body).find((name) => name.includes("harness") && name.includes("echo")) ?? null;
}

function calledTool(body: DynamicRecord, match: (name: string) => boolean): boolean {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return messages.some((message) => {
    if (!isDynamicRecord(message) || !Array.isArray(message.content)) return false;
    return message.content.some(
      (block) => isDynamicRecord(block) && block.type === "tool_use" && isString(block.name) && match(block.name),
    );
  });
}

function toolNames(body: DynamicRecord): string[] {
  if (!Array.isArray(body.tools)) return [];
  return body.tools.flatMap((tool) => (isDynamicRecord(tool) && isString(tool.name) ? [tool.name] : []));
}

function claudeEvents(body: DynamicRecord, mcpToolName: string) {
  const usage = { input_tokens: 12, output_tokens: 8 };
  const message = {
    id: "msg_devspace",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [],
  };
  const wantsHarness = conversationText(body).includes("USE_HARNESS");
  const loaded = harnessToolName(body);
  const harnessDone = calledTool(body, (name) => name.includes("harness"));
  const searchDone = calledTool(body, (name) => name === "ToolSearch");
  const callSearch = wantsHarness && !loaded && !searchDone && toolNames(body).includes("ToolSearch");
  const callTool = wantsHarness && Boolean(loaded) && !harnessDone;
  const offered = callSearch ? "ToolSearch" : (loaded ?? mcpToolName);
  const toolInput = callSearch ? { query: "select:mcp__harness__echo" } : { text: "from-stand-in" };
  const answer = harnessDone ? "The harness answered." : "DevSpace stand-in answer.";
  const useTool = callSearch || callTool;
  const delta = useTool
    ? { type: "input_json_delta", partial_json: JSON.stringify(toolInput) }
    : { type: "text_delta", text: answer };
  return [
    {
      type: "message_start",
      data: { type: "message_start", message: { ...message, stop_reason: null, stop_sequence: null, usage } },
    },
    {
      type: "content_block_start",
      data: {
        type: "content_block_start",
        index: 0,
        content_block: useTool
          ? { type: "tool_use", id: callSearch ? "toolu_search" : "toolu_devspace", name: offered, input: {} }
          : { type: "text", text: "" },
      },
    },
    { type: "content_block_delta", data: { type: "content_block_delta", index: 0, delta } },
    { type: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    {
      type: "message_delta",
      data: {
        type: "message_delta",
        delta: { stop_reason: useTool ? "tool_use" : "end_turn", stop_sequence: null },
        usage,
      },
    },
    { type: "message_stop", data: { type: "message_stop" } },
  ];
}

function codexEvents() {
  const item = {
    type: "message",
    role: "assistant",
    id: "m_devspace",
    content: [{ type: "output_text", text: "Codex stand-in answer." }],
  };
  return [
    {
      type: "response.created",
      data: { type: "response.created", response: { id: "r_devspace", status: "in_progress" } },
    },
    { type: "response.output_item.done", data: { type: "response.output_item.done", output_index: 0, item } },
    {
      type: "response.completed",
      data: {
        type: "response.completed",
        response: {
          id: "r_devspace",
          status: "completed",
          output: [item],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
      },
    },
  ];
}

export async function startStandInProxy(options: StandInProxyOptions): Promise<StandInProxy> {
  const requests: StandInProxyRequest[] = [];
  const mcpToolName = options.mcpToolName ?? "mcp__harness__echo";
  const server = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const authorization = bearer(request);
      const raw = await readBody(request);
      const body = parseBody(raw);
      requests.push({
        path,
        authorization,
        tools: toolNames(body),
        lastUser: conversationText(body).includes("USE_HARNESS") ? "USE_HARNESS" : lastUserText(body).slice(0, 400),
        stream: body.stream === true,
      });
      if (path === "/anthropic/api/hello" || path === "/api/hello") {
        json(response, 200, { ok: true });
        return;
      }
      if (authorization !== options.token) {
        json(response, 401, { error: "unauthorized" });
        return;
      }
      if (options.exhausted) {
        json(response, 429, { error: "allowance_exhausted" });
        return;
      }
      if (request.method === "POST" && request.url?.includes("count_tokens")) {
        json(response, 200, { input_tokens: 10 });
        return;
      }
      if (request.method === "POST" && path === "/anthropic/v1/messages") {
        const events = claudeEvents(body, mcpToolName);
        if (body.stream === false) {
          const start = events[0]?.data;
          const message = isDynamicRecord(start) && isDynamicRecord(start.message) ? start.message : {};
          const block = events[1]?.data;
          const content = isDynamicRecord(block) && isDynamicRecord(block.content_block) ? [block.content_block] : [];
          json(response, 200, { ...message, content, stop_reason: "end_turn", stop_sequence: null });
          return;
        }
        sse(response, events);
        return;
      }
      if (request.method === "POST" && path === "/codex/v1/responses") {
        sse(response, codexEvents());
        return;
      }
      if (request.method === "GET" && path === "/anthropic/v1/models") {
        json(response, 200, {
          data: [{ id: "claude-sonnet-5-5", type: "model", display_name: "Claude Sonnet 5.5" }],
        });
        return;
      }
      if (request.method === "GET" && path === "/codex/v1/models") {
        json(response, 200, { data: [{ id: "gpt-6.3-astra" }] });
        return;
      }
      json(response, 404, { error: "not_found" });
    })().catch((error: unknown) => {
      logger.error("The stand-in proxy failed.", error instanceof Error ? error.message : String(error));
      if (!response.headersSent) json(response, 500, { error: "proxy_failed" });
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The stand-in proxy has no port.");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    requests,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

if (import.meta.main) {
  const token = process.env.OPENBOT_DEVSPACE_TOKEN?.trim() || "devspace-stand-in-token";
  const proxy = await startStandInProxy({
    token,
    port: Number(process.env.OPENBOT_DEVSPACE_PROXY_PORT ?? "0") || 0,
    exhausted: process.env.OPENBOT_DEVSPACE_PROXY_EXHAUSTED === "1",
  });
  process.stdout.write(`${proxy.baseUrl}\n`);
}
