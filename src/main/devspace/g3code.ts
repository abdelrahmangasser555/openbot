import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import type { DevSpaceConfig, DevSpaceG3Config } from "./config";
import { readJsonText } from "./json";
import type { DevSpaceTool, DevSpaceToolResult } from "./workspace";
import { toolText } from "./workspace";

const str = { type: "string", minLength: 1 };

const createProperties = {
  project: { ...str, description: "Project id or path inside the shared workspaces folder." },
  prompt: { ...str, maxLength: 120000 },
  title: { ...str, maxLength: 200 },
  provider: { ...str, description: "Provider instance id, for example claude or codex." },
  model: str,
  worktree: {
    anyOf: [{ type: "boolean" }, str],
    description:
      "true: new git worktree. A string: new worktree based on that branch, tag, or commit. false: use the project folder.",
  },
  branch: { ...str, description: "Name of the new branch for this thread's worktree." },
  existingWorktree: { ...str, description: "Absolute path of an existing worktree of this project to reuse." },
  clientRequestId: { ...str, maxLength: 256 },
};

export const DEVSPACE_G3_TOOLS: DevSpaceTool[] = [
  {
    name: "list_threads",
    description: "List G3 Code threads, optionally for one project id or workspace path.",
    inputSchema: {
      type: "object",
      properties: {
        project: str,
        limit: { type: "integer", minimum: 1, maximum: 100 },
        cursor: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_thread",
    description:
      "Create a G3 Code coding thread and optionally send its first prompt. Wakes the user's remote G3 Code pod when needed. Git projects use a separate worktree by default.",
    inputSchema: {
      type: "object",
      properties: createProperties,
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "create_parallel_threads",
    description:
      "Start several G3 Code coding threads in parallel, each in its own git worktree. Wakes remote G3 Code once before dispatching.",
    inputSchema: {
      type: "object",
      properties: {
        threads: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: {
            type: "object",
            properties: {
              project: createProperties.project,
              prompt: createProperties.prompt,
              title: createProperties.title,
              provider: createProperties.provider,
              model: createProperties.model,
              branch: createProperties.branch,
              clientRequestId: createProperties.clientRequestId,
            },
            required: ["project", "prompt"],
            additionalProperties: false,
          },
        },
      },
      required: ["threads"],
      additionalProperties: false,
    },
  },
  {
    name: "send_prompt",
    description: "Send a follow-up prompt to an existing G3 Code thread.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: str,
        prompt: { ...str, maxLength: 120000 },
        mode: { type: "string", enum: ["queue", "auto", "steer"] },
        clientRequestId: { ...str, maxLength: 256 },
      },
      required: ["threadId", "prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "get_thread_status",
    description: "Get a G3 Code thread's status, worktree, branch, and messages.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: str,
        messages: { type: "integer", minimum: 1, maximum: 100 },
        afterPosition: { type: "integer", minimum: -1 },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

class G3HttpError extends Error {
  readonly status: number;
  constructor(status: number, operation: string) {
    super(`G3 Code ${operation} failed with HTTP ${status}.`);
    this.status = status;
  }
}

function retryable(error: unknown): boolean {
  if (error instanceof G3HttpError) return [404, 429, 502, 503, 504].includes(error.status);
  return error instanceof TypeError;
}

async function readRpcResponse(response: Response, id: number): Promise<DynamicRecord> {
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream") && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const chunk = await reader.read();
        buffer += decoder.decode(chunk.value, { stream: !chunk.done });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = chunk.done ? "" : (events.pop() ?? "");
        for (const event of events) {
          const data = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).replace(/^ /, ""))
            .join("\n");
          if (!data) continue;
          const parsed = readJsonText(data);
          if (isDynamicRecord(parsed) && parsed.id === id) return parsed;
        }
        if (chunk.done) break;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    throw new Error("G3 Code returned no matching MCP response.");
  }
  const parsed = readJsonText(await response.text());
  if (!isDynamicRecord(parsed) || parsed.id !== id) throw new Error("G3 Code returned an invalid MCP response.");
  return parsed;
}

function toResult(value: unknown): DevSpaceToolResult {
  if (isDynamicRecord(value) && Array.isArray(value.content)) {
    const content = value.content.flatMap((item) =>
      isDynamicRecord(item) && item.type === "text" && isString(item.text)
        ? [{ type: "text" as const, text: item.text }]
        : [],
    );
    return {
      content:
        content.length > 0 || value.content.length === 0
          ? content
          : [{ type: "text", text: JSON.stringify(value.content) }],
      ...(value.isError === true ? { isError: true } : {}),
      ...(isDynamicRecord(value.structuredContent) ? { structuredContent: value.structuredContent } : {}),
    };
  }
  return toolText(value ?? null);
}

export class DevSpaceG3Client {
  readonly #config: DevSpaceG3Config;
  readonly #remote: boolean;
  readonly #abort = new AbortController();
  #session = "";
  #protocol = "";
  #connected = false;
  #connecting: Promise<void> | null = null;
  #id = 0;
  #tools = new Map<string, string>();

  constructor(config: DevSpaceG3Config, mode: DevSpaceConfig["executionMode"]) {
    this.#config = config;
    this.#remote = mode === "remote";
  }

  #headers(): Record<string, string> {
    return {
      authorization: `Bearer ${this.#config.token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.#session ? { "mcp-session-id": this.#session } : {}),
      ...(this.#protocol ? { "mcp-protocol-version": this.#protocol } : {}),
    };
  }

  async #request(method: string, params: DynamicRecord, notification = false, timeoutMs = 60_000): Promise<unknown> {
    const id = ++this.#id;
    const response = await fetch(this.#config.url, {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(notification ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
      redirect: "manual",
      signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new G3HttpError(response.status, method);
    }
    if (notification) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (method === "initialize") this.#session = response.headers.get("mcp-session-id") ?? "";
    const message = await readRpcResponse(response, id);
    if (isDynamicRecord(message.error)) {
      throw new Error(
        isString(message.error.message) ? `G3 Code: ${message.error.message}` : "G3 Code returned an MCP error.",
      );
    }
    return message.result;
  }

  async #wake(deadline: number): Promise<void> {
    if (!this.#remote || !this.#config.wakeUrl) return;
    for (;;) {
      try {
        const response = await fetch(this.#config.wakeUrl, {
          method: "POST",
          headers: { authorization: `Bearer ${this.#config.token}`, "content-type": "application/json" },
          body: "{}",
          redirect: "manual",
          signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]),
        });
        await response.body?.cancel().catch(() => undefined);
        if (!response.ok) throw new G3HttpError(response.status, "wake");
        return;
      } catch (error) {
        if (this.#abort.signal.aborted || !retryable(error) || Date.now() >= deadline) throw error;
        await delay(Math.min(500, Math.max(1, deadline - Date.now())), undefined, { signal: this.#abort.signal });
      }
    }
  }

  async #initialize(deadline: number): Promise<void> {
    for (;;) {
      this.#session = "";
      this.#protocol = "";
      try {
        const timeout = Math.max(1, Math.min(this.#config.wakeTimeoutMs, deadline - Date.now()));
        const result = await this.#request(
          "initialize",
          {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "devspace-openbot", version: "1" },
          },
          false,
          timeout,
        );
        if (!isDynamicRecord(result)) throw new Error("G3 Code returned an invalid initialization response.");
        this.#protocol = isString(result.protocolVersion) ? result.protocolVersion : "2025-06-18";
        await this.#request("notifications/initialized", {}, true);
        const tools = new Map<string, string>();
        let cursor = "";
        for (let page = 0; page < 20; page += 1) {
          const listed = await this.#request("tools/list", cursor ? { cursor } : {});
          if (!isDynamicRecord(listed) || !Array.isArray(listed.tools))
            throw new Error("G3 Code returned an invalid tool list.");
          for (const tool of listed.tools) {
            if (isDynamicRecord(tool) && isString(tool.name)) tools.set(tool.name, tool.name);
          }
          cursor = isString(listed.nextCursor) ? listed.nextCursor : "";
          if (!cursor) break;
        }
        for (const name of ["list_threads", "create_thread", "send_prompt", "get_thread_status"]) {
          if (!tools.has(name)) throw new Error(`G3 Code does not provide the required tool ${name}.`);
        }
        this.#tools = tools;
        this.#connected = true;
        return;
      } catch (error) {
        // Only initialization is retried. A tool call that may have created a thread is never repeated automatically.
        if (!this.#remote || this.#abort.signal.aborted || !retryable(error) || Date.now() >= deadline) throw error;
        await delay(Math.min(500, Math.max(1, deadline - Date.now())), undefined, { signal: this.#abort.signal });
      }
    }
  }

  async connect(): Promise<void> {
    if (this.#connected) return;
    if (!this.#connecting) {
      const deadline = Date.now() + this.#config.wakeTimeoutMs;
      this.#connecting = (async () => {
        await this.#wake(deadline);
        await this.#initialize(deadline);
      })().finally(() => {
        this.#connecting = null;
      });
    }
    await this.#connecting;
  }

  async #call(name: string, args: DynamicRecord): Promise<DevSpaceToolResult> {
    await this.connect();
    const tool = this.#tools.get(name);
    if (!tool) throw new Error(`G3 Code does not provide the tool ${name}.`);
    try {
      return toResult(await this.#request("tools/call", { name: tool, arguments: args }));
    } catch (error) {
      // A sleeping pod or expired session: reconnect on the next call.
      if (!(error instanceof G3HttpError) || [401, 403, 404, 502, 503, 504].includes(error.status)) {
        this.#connected = false;
      }
      // 404 and 503 from a wake-on-demand gateway mean the request was not delivered.
      // Do not retry other failures, because the coding thread may already exist.
      if (this.#remote && error instanceof G3HttpError && (error.status === 404 || error.status === 503)) {
        await this.connect();
        return toResult(await this.#request("tools/call", { name: tool, arguments: args }));
      }
      throw error;
    }
  }

  async call(name: string, args: unknown): Promise<DevSpaceToolResult> {
    if (!isDynamicRecord(args)) throw new Error("Tool arguments must be an object.");
    if (name === "create_parallel_threads") {
      const threads = args.threads;
      if (!Array.isArray(threads) || threads.length < 1 || threads.length > 8)
        throw new Error("threads must contain between 1 and 8 threads.");
      const prepared = threads.map((thread) => {
        if (
          !isDynamicRecord(thread) ||
          !isString(thread.project) ||
          !thread.project.trim() ||
          !isString(thread.prompt) ||
          !thread.prompt.trim()
        )
          throw new Error("Each parallel thread needs a project and a prompt.");
        const allowed = new Set(["project", "prompt", "title", "provider", "model", "branch", "clientRequestId"]);
        for (const key of Object.keys(thread)) {
          if (!allowed.has(key)) throw new Error(`Unknown parallel thread argument: ${key}.`);
        }
        return {
          ...thread,
          worktree: true,
          clientRequestId: isString(thread.clientRequestId) ? thread.clientRequestId : randomUUID(),
        };
      });
      await this.connect();
      const results = await Promise.all(
        prepared.map(async (thread, index) => {
          try {
            const result = await this.#call("create_thread", thread);
            return { index, ok: result.isError !== true, result };
          } catch (error) {
            return { index, ok: false, error: error instanceof Error ? error.message : String(error) };
          }
        }),
      );
      return toolText(
        { threads: results },
        results.some((result) => !result.ok),
      );
    }
    if (!["list_threads", "create_thread", "send_prompt", "get_thread_status"].includes(name))
      throw new Error(`Unknown G3 Code tool: ${name}.`);
    return this.#call(name, args);
  }

  close(): void {
    this.#abort.abort();
    this.#connected = false;
  }
}
