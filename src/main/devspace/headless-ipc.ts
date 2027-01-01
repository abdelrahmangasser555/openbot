import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { DevSpaceBriefing } from "./briefing";
import {
  DEVSPACE_BOT_AVATAR_SEED,
  DEVSPACE_BOT_DESCRIPTION,
  DEVSPACE_BOT_MODEL,
  DEVSPACE_BOT_NAME,
  DEVSPACE_BOT_TITLE,
  type DevSpaceConfig,
} from "./config";
import { DEVSPACE_G3_TOOLS, DevSpaceG3Client } from "./g3code";
import type { DevSpaceHeadless } from "./headless";
import { listDevSpaceSkills } from "./skills-dir";

export interface DevSpaceHeadlessIpcOptions {
  config: DevSpaceConfig;
  headless: DevSpaceHeadless;
  userDataPath: string;
  environment?: NodeJS.ProcessEnv;
  getBriefing: () => DevSpaceBriefing | null;
  getUser: () => { id: string; email: string; name: string };
  broadcast: (channel: string, args: unknown[]) => void;
}

export type IpcPrimitive = string | number | boolean | null | undefined;
export type IpcValue = IpcPrimitive | IpcValue[] | { [key: string]: IpcValue };
export type IpcObject = { [key: string]: IpcValue };

function toIpcValue(value: unknown): IpcValue {
  if (value === null || value === undefined) return value;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(toIpcValue);
  if (isDynamicRecord(value)) {
    const out: IpcObject = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = toIpcValue(v);
    }
    return out;
  }
  return null;
}

function asIpcObject(value: unknown): IpcObject {
  const converted = toIpcValue(value);
  if (converted && typeof converted === "object" && !Array.isArray(converted)) return converted;
  return {};
}

export interface DevSpaceHeadlessIpc {
  invoke: (channel: string, payload: unknown) => Promise<unknown>;
  notifyOpen: (open: { kind: "chat"; chatId: string }) => void;
}

type StoredMessage = {
  id: string;
  turnId?: string;
  turnStartedAt?: string;
  author: "user" | "assistant" | "agent" | "system";
  text: string;
  createdAt: string;
  status: "streaming" | "completed" | "failed" | "interrupted";
  source?: "user" | "assistant" | "agent" | "system" | "routine";
  trace?: {
    startedAt: string;
    endedAt: string | null;
    steps: Array<{
      id: string;
      kind: "reasoning" | "tool" | "message";
      text?: string;
      toolName?: string;
      command?: string;
      startedAt: string;
      endedAt: string | null;
      failed?: true;
      error?: string;
    }>;
  };
};

type StoredAgent = {
  id: string;
  name: string;
  title: string;
  description: string;
  notifications: boolean;
  provider: string;
  model: string;
  reasoningEffort: string;
  access: string;
  computerUse: boolean;
  threadId: string | null;
  workspacePath: string;
  preview: string;
  updatedAt: string;
  avatarSeed: string;
  avatarHue: string | null;
  avatarUrl: string | null;
  additionalFolders: string[];
  revision: number;
  messages: StoredMessage[];
};

function nowIso(): string {
  return new Date().toISOString();
}

function briefingMarkdown(briefing: DevSpaceBriefing | null, userName: string): string {
  if (!briefing) {
    return `**Morning briefing** — Welcome back, ${userName}.\n\nYour DevSpace Assistant is ready. You can ask questions, inspect your workspace, or delegate coding tasks to **G3 Code** via MCP.`;
  }
  if (!briefing.markdown.trim()) {
    return `**Daily Brain (${briefing.day})**\n\nNo brain entries recorded yet today. Ask me anything or delegate a coding task to **G3 Code**.`;
  }
  return `**Daily Brain — ${briefing.folderLabel} (${briefing.day})**\n\n${briefing.markdown.trim()}`;
}

function serializeAgent(agent: StoredAgent) {
  const { messages: _m, revision: _r, ...summary } = agent;
  return summary;
}

function parseG3Intent(
  text: string,
  workspacesDir: string,
): {
  tool: "list_threads" | "create_thread" | "get_thread_status" | "send_prompt";
  args: IpcObject;
} | null {
  const lower = text.toLowerCase();
  const mentionsG3 = /g3|coding task|worktree|thread|code\b/i.test(text);
  if (!mentionsG3) return null;

  const statusMatch = text.match(/(?:status|check|read|inspect).*thread\s+([a-zA-Z0-9_-]+)/i);
  if (statusMatch?.[1]) {
    return { tool: "get_thread_status", args: { threadId: statusMatch[1] } };
  }

  if (/\b(start|create|open|launch|new|run)\b.*\b(task|thread|coding|project|worktree)\b/i.test(lower)) {
    const pathMatch = text.match(/(\/[a-zA-Z0-9._/-]+)/);
    const rawProject = pathMatch?.[1] || workspacesDir || "/workspaces";
    const project =
      workspacesDir && (rawProject === "/workspaces" || rawProject.startsWith("/workspaces/"))
        ? rawProject === "/workspaces"
          ? workspacesDir
          : join(workspacesDir, rawProject.slice("/workspaces/".length))
        : rawProject;
    const titleMatch = text.match(/title[:\s]+["']([^"']+)["']/i);
    return {
      tool: "create_thread",
      args: {
        project,
        title: titleMatch?.[1] || "Devsist G3 Code task",
        worktree: false,
      },
    };
  }

  return { tool: "list_threads", args: { limit: 20 } };
}

export function createDevSpaceHeadlessIpc(options: DevSpaceHeadlessIpcOptions): DevSpaceHeadlessIpc {
  const { config, headless, userDataPath, getBriefing, getUser, broadcast } = options;
  const environment = options.environment ?? process.env;
  const g3Client = config.g3 ? new DevSpaceG3Client(config.g3, config.executionMode) : null;
  const stateFile = join(userDataPath, "devsist-headless-chats.json");

  const startedAt = nowIso();
  const defaultAgentId = headless.agent.id;
  const brainAgentId = "brain-today";
  const agents = new Map<string, StoredAgent>();
  let appearance = { theme: "dark", windowGlass: false };
  let language = "en";
  let initialized = false;

  const ensureAgents = () => {
    if (initialized) return;
    initialized = true;
    const user = getUser();
    const briefing = getBriefing();
    const briefingText = briefingMarkdown(briefing, user.name);
    const extraFolders = config.workspacesDir ? [config.workspacesDir] : [];

    agents.set(defaultAgentId, {
      id: defaultAgentId,
      name: DEVSPACE_BOT_NAME,
      title: DEVSPACE_BOT_TITLE,
      description: DEVSPACE_BOT_DESCRIPTION,
      notifications: true,
      provider: config.localProvider || "claude",
      model: DEVSPACE_BOT_MODEL,
      reasoningEffort: "low",
      access: "full",
      computerUse: false,
      threadId: `thread-${defaultAgentId}`,
      workspacePath: headless.agent.workspacePath,
      preview: "Morning briefing",
      updatedAt: startedAt,
      avatarSeed: DEVSPACE_BOT_AVATAR_SEED,
      avatarHue: null,
      avatarUrl: null,
      additionalFolders: extraFolders,
      revision: 1,
      messages: [
        {
          id: `msg-briefing-${defaultAgentId}`,
          author: "assistant",
          source: "assistant",
          text: briefingText,
          createdAt: startedAt,
          status: "completed",
        },
      ],
    });

    agents.set(brainAgentId, {
      id: brainAgentId,
      name: "Brain Today",
      title: "Daily Brain",
      description: "Today's DevSpace brain notes and morning briefing.",
      notifications: true,
      provider: config.localProvider || "claude",
      model: DEVSPACE_BOT_MODEL,
      reasoningEffort: "low",
      access: "full",
      computerUse: false,
      threadId: "thread-brain-today",
      workspacePath: headless.agent.workspacePath,
      preview: briefing ? `Daily Brain (${briefing.day})` : "Morning briefing",
      updatedAt: startedAt,
      avatarSeed: "devspace-brain-today",
      avatarHue: null,
      avatarUrl: null,
      additionalFolders: extraFolders,
      revision: 1,
      messages: [
        {
          id: "msg-brain-today-welcome",
          author: "assistant",
          source: "assistant",
          text: briefingText,
          createdAt: startedAt,
          status: "completed",
        },
      ],
    });
  };

  const persist = async () => {
    try {
      await mkdir(userDataPath, { recursive: true });
      await writeFile(stateFile, JSON.stringify([...agents.values()], null, 2), { mode: 0o600 });
    } catch {
      // ignore persistence errors
    }
  };

  const emitScoped = (event: IpcObject) => {
    broadcast("agent:event", [{ serverId: "local", event }]);
  };

  const emitConversation = (agent: StoredAgent) => {
    emitScoped({
      type: "conversation",
      snapshot: {
        agentId: agent.id,
        threadId: agent.threadId,
        activeTurnId: null,
        revision: agent.revision,
        messages: agent.messages,
      },
    });
    emitScoped({
      type: "agents-changed",
      agents: [...agents.values()].map(serializeAgent),
    });
  };

  const runAssistantTurn = async (agent: StoredAgent, userText: string) => {
    const turnId = `turn-${randomUUID()}`;
    const turnStart = nowIso();
    const steps: NonNullable<StoredMessage["trace"]>["steps"] = [];
    let replyText = "";

    const g3Intent = parseG3Intent(userText, config.workspacesDir);
    if (g3Intent && g3Client) {
      const stepId = `step-${randomUUID()}`;
      const stepStart = nowIso();
      try {
        const result = await g3Client.call(g3Intent.tool, g3Intent.args);
        const stepEnd = nowIso();
        const formattedResult = JSON.stringify(result, null, 2);
        steps.push({
          id: stepId,
          kind: "tool",
          toolName: `devspace_g3_code.${g3Intent.tool}`,
          command: JSON.stringify(g3Intent.args),
          text: formattedResult.slice(0, 480),
          startedAt: stepStart,
          endedAt: stepEnd,
        });
        replyText = [
          `Called **G3 Code** via MCP tool \`devspace_g3_code.${g3Intent.tool}\`.`,
          "",
          "```json",
          formattedResult.slice(0, 3500),
          "```",
          "",
          "_Note: Model reasoning used the local DevSpace tool harness (no LLM provider API key configured); the G3 Code MCP call and response above are live._",
        ].join("\n");
      } catch (error) {
        const stepEnd = nowIso();
        const errMsg = error instanceof Error ? error.message : String(error);
        steps.push({
          id: stepId,
          kind: "tool",
          toolName: `devspace_g3_code.${g3Intent.tool}`,
          command: JSON.stringify(g3Intent.args),
          startedAt: stepStart,
          endedAt: stepEnd,
          failed: true,
          error: errMsg.slice(0, 480),
        });
        replyText = `Attempted to call G3 Code tool \`${g3Intent.tool}\`, but G3 Code returned an error: ${errMsg}`;
      }
    } else if (g3Intent && !g3Client) {
      replyText =
        "G3 Code MCP bridge is not configured for this session (DEVSPACE_G3CODE_MCP_URL / DEVSPACE_G3CODE_MCP_TOKEN not set). Launch G3 Code from Dev Box to connect it.";
    } else {
      const g3ToolsList = g3Client ? DEVSPACE_G3_TOOLS.map((t) => `\`${t.name}\``).join(", ") : "not connected";
      replyText = [
        `Received your message: "${userText.slice(0, 200)}"`,
        "",
        `- **Workspace**: \`${config.workspacesDir || "/workspaces"}\``,
        `- **G3 Code MCP tools**: ${g3ToolsList}`,
        "",
        "Try asking me to **list G3 Code threads** or **start a coding task in G3 Code** to run a live MCP tool call.",
        "",
        "_Note: No LLM provider API key is configured on this box, so general replies use the local DevSpace stub while G3 Code MCP calls execute live._",
      ].join("\n");
    }

    const turnEnd = nowIso();
    const assistantMsg: StoredMessage = {
      id: `msg-${randomUUID()}`,
      turnId,
      turnStartedAt: turnStart,
      author: "assistant",
      source: "assistant",
      text: replyText,
      createdAt: turnEnd,
      status: "completed",
      ...(steps.length > 0
        ? {
            trace: {
              startedAt: turnStart,
              endedAt: turnEnd,
              steps,
            },
          }
        : {}),
    };
    agent.messages.push(assistantMsg);
    agent.revision += 1;
    agent.updatedAt = turnEnd;
    agent.preview = replyText.replace(/\s+/g, " ").slice(0, 120);
    await persist();
    emitConversation(agent);
    emitScoped({
      type: "turn-completed",
      agentId: agent.id,
      threadId: agent.threadId || `thread-${agent.id}`,
      turnId,
      status: "completed",
      origin: "user",
      answersUser: true,
    });
  };

  const models = [
    {
      provider: "claude",
      id: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      description: "DevSpace default model for Devsist.",
      defaultReasoningEffort: "low",
      supportedReasoningEfforts: ["low", "medium", "high"],
    },
    {
      provider: "codex",
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
      description: "Coding and workspace orchestration.",
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: ["low", "medium", "high"],
    },
  ];

  const runtimeSnapshot = () => ({
    agents: [...agents.values()].map((a) => ({
      id: a.id,
      name: a.name,
      notifications: a.notifications,
      preview: a.preview,
      updatedAt: a.updatedAt,
      avatarSeed: a.avatarSeed,
      avatarHue: a.avatarHue,
      avatarUrl: a.avatarUrl,
    })),
    activeTurns: [],
    work: [],
    latestMessages: [...agents.values()].flatMap((a) => {
      const last = a.messages.at(-1);
      return last
        ? [{ agentId: a.id, messageId: last.id, text: last.text.slice(0, 160), createdAt: last.createdAt }]
        : [];
    }),
    attentionComplete: true,
    pendingPrompts: [],
    pendingApprovals: [],
    pendingBrowserTakeovers: [],
    failedTurns: [],
    usageLimits: [],
    usageLimitedModels: [],
    failedModels: [],
    agentFailedModels: [],
    agentsWithPoolRoom: [],
    subagents: [],
  });

  const mcpServersList = () =>
    headless.mcpServers.map((s, idx) => ({
      id: `mcp-devspace-${idx}`,
      name: s.name,
      transport: s.transport === "stdio" ? "stdio" : "http",
      enabled: true,
      command: s.command ?? "",
      args: s.args ?? [],
      env: [],
      envPassthrough: [],
      workingDirectory: "",
      url: s.url ?? "",
      headers: s.headers.map((h) => ({ key: h.key, value: h.value })),
    }));

  const agentStatus = () => ({
    phase: "ready",
    cliVersion: null,
    auth: {
      kind: "unknown",
    },
    providers: [
      {
        id: "codex",
        state: "available",
        version: "devspace",
        message: null,
      },
      {
        id: "claude",
        state: "available",
        version: "devspace",
        message: null,
      },
      {
        id: "grok",
        state: "not-installed",
        version: null,
        message: "Grok is not downloaded. Download it in OpenBot to continue.",
      },
      {
        id: "opencode",
        state: "not-installed",
        version: null,
        message: "OpenCode is not downloaded. Download it in OpenBot to continue.",
        endpointsPending: false,
      },
      {
        id: "antigravity",
        state: "not-installed",
        version: null,
        message: "Gemini is not downloaded. Download it in OpenBot to continue.",
      },
      {
        id: "cursor",
        state: "not-installed",
        version: null,
        message: "Cursor is not downloaded. Download it in OpenBot to continue.",
      },
      {
        id: "cline",
        state: "not-installed",
        version: null,
        message: "Cline is not downloaded. Download it in OpenBot to continue.",
      },
      {
        id: "pi",
        state: "not-installed",
        version: null,
        message: "The Pi CLI is not installed. Download it in Settings.",
        endpointsPending: false,
      },
      {
        id: "muse",
        state: "not-installed",
        version: null,
        message: "The Muse Code CLI is not installed. Download it in Settings.",
      },
      {
        id: "inception",
        state: "not-installed",
        version: null,
        message: "The Pi CLI is not installed. Download it in Settings.",
      },
      {
        id: "deepseek",
        state: "not-installed",
        version: null,
        message: "The Pi CLI is not installed. Download it in Settings.",
      },
      {
        id: "openrouter",
        state: "not-installed",
        version: null,
        message: "The Pi CLI is not installed. Download it in Settings.",
      },
      {
        id: "hermes",
        state: "not-installed",
        version: null,
        message: "Hermes Agent is not installed. Install it, then try again.",
      },
      {
        id: "acp",
        state: "not-installed",
        version: null,
        message: "No custom agent is saved.",
      },
      {
        id: "kimi",
        state: "not-installed",
        version: null,
        message: "Kimi is not downloaded. Download it in OpenBot to continue.",
      },
      {
        id: "devin",
        state: "not-installed",
        version: null,
        message: "The Devin CLI is not installed. Download it in Settings.",
      },
      {
        id: "copilot",
        state: "not-installed",
        version: null,
        message: "The GitHub Copilot CLI is not installed. Download it in Settings.",
      },
      {
        id: "mistral",
        state: "not-installed",
        version: null,
        message: "The Mistral CLI is not installed. Download it in Settings.",
      },
    ],
    capabilities: {
      chat: "ready",
      browser: "ready",
      computerUse: "unavailable",
    },
    message: null,
    fullAccess: true,
  });

  const invoke = async (channel: string, rawPayload: unknown): Promise<IpcValue> => {
    ensureAgents();
    const payload = asIpcObject(rawPayload);
    const inner =
      payload.payload && typeof payload.payload === "object" && !Array.isArray(payload.payload)
        ? payload.payload
        : payload;

    switch (channel) {
      case "auth:get-state": {
        const user = getUser();
        return {
          status: "signed_in",
          user: { id: user.id, email: user.email, name: user.name, avatarUrl: null },
        };
      }
      case "app:get-info":
        return {
          name: "Devsist",
          version: "0.96.5-devspace",
          platform: process.platform,
          variant: "dev",
          softwareRendering: false,
          meetEnabled: false,
        };
      case "app:get-setup-state":
        return { completed: true, preferredProvider: "claude", preferredModel: DEVSPACE_BOT_MODEL };
      case "app:get-appearance-preference":
        return appearance;
      case "app:set-appearance-preference":
        appearance = { ...appearance, ...inner };
        return appearance;
      case "app:get-language-preference":
        return { language };
      case "app:set-language-preference":
        if (typeof inner.language === "string") language = inner.language;
        return { language };
      case "app:get-interface-size-preference":
        return { size: "default", zoomFactor: 1 };
      case "app:get-logo-color-preference":
        return { color: "default" };
      case "app:get-behavior-preference":
        return { launchAtLogin: false, minimizeToTray: false, closeToTray: false, keepAwake: false };
      case "app:get-analytics-preference":
        return { enabled: false };
      case "app:get-approval-automation":
        return { mode: "ask" };
      case "app:get-busy-message-mode":
        return { mode: "steer" };
      case "app:get-agent-defaults":
        return { provider: "claude", model: DEVSPACE_BOT_MODEL, reasoningEffort: "low" };
      case "app:get-agent-memory-limit":
        return { limitMb: 512 };
      case "app:get-remote-session-reuse":
        return { enabled: true };
      case "app:get-external-link-preference":
        return { browser: "default", fallback: "system" };
      case "app:list-external-link-browsers":
        return { browsers: [] };
      case "app:get-chat-windows":
        return [];
      case "app:file-windows-work":
        return false;
      case "app:report-renderer-timing":
        return null;
      case "servers:list":
        return [
          {
            id: "local",
            notificationsMuted: false,
            notificationsMutedUntil: null,
            notificationLevel: "all",
            name: "DevSpace",
            kind: "local",
            state: "online",
            apiUrl: null,
            remoteDesktopAvailable: false,
            logoUrl: null,
            role: null,
            active: true,
            compatibility: null,
            issue: null,
            appearance: null,
          },
        ];
      case "servers:mcp:list":
        return mcpServersList();
      case "servers:get-presence-for":
        return { members: [] };
      case "host:get-status":
        return {
          phase: "unconfigured",
          configured: false,
          enabledOnLaunch: false,
          serverId: null,
          serverName: null,
          logoUrl: null,
          appearance: null,
          apiUrl: null,
          apiOnline: false,
          remoteDesktopReady: false,
          remoteDesktopScreenRecordingDenied: false,
          remoteDesktopNeedsX11Session: false,
          remoteDesktopUnattended: false,
          remoteDesktopActiveSessions: 0,
          remoteDesktopMaxSessions: 4,
          message: null,
          formerMemberIds: [],
        };
      case "host:get-analytics":
        return {
          startDate: startedAt.slice(0, 10),
          endDate: startedAt.slice(0, 10),
          timeZone: "UTC",
          collectionStartedAt: startedAt,
          updatedAt: null,
          totals: {
            uncachedInput: null,
            cachedInput: null,
            cacheCreation: null,
            output: null,
            processedTokens: 0,
            estimatedCostUsd: null,
            sessions: 0,
            userMessages: 0,
            assistantMessages: 0,
            turns: 0,
            missingUsageTurns: 0,
            unpricedRecords: 0,
            incompleteRecords: 0,
          },
          daily: [],
          models: [],
          agents: [],
          providerDaily: [],
          skills: [],
        };
      case "host:get-recap":
        return {
          year: new Date().getUTCFullYear(),
          start: startedAt.slice(0, 10),
          end: startedAt.slice(0, 10),
          timeZone: "UTC",
          daily: [],
          userDaily: [],
          hourly: new Array(24).fill(0),
          dayparts: { morning: [], afternoon: [], evening: [], night: [] },
          activeAgents: agents.size,
          agents: [],
          models: [],
          tokens: 0,
          outputTokens: 0,
          otherRuns: 0,
          routines: [],
        };
      case "host-admin:get-app-studio":
        return { enabled: true };
      case "host-admin:get-personality":
        return { responseStyle: "natural" };
      case "agent:list":
        return [...agents.values()].map(serializeAgent);
      case "agent:get-status":
        return agentStatus();
      case "agent:get-runtime-snapshot":
        return runtimeSnapshot();
      case "agent:list-models":
        return models;
      case "agent:read-conversation-page": {
        const agentId = String(inner.agentId || payload.agentId || defaultAgentId);
        const agent = agents.get(agentId) ?? agents.get(defaultAgentId) ?? agents.values().next().value;
        if (!agent) throw new Error("No DevSpace agent initialized");
        return {
          agentId: agent.id,
          threadId: agent.threadId,
          activeTurnId: null,
          revision: agent.revision,
          messages: agent.messages,
          references: {},
          pageInfo: { hasOlder: false, olderCursor: null },
          readState: { unreadCount: 0, firstUnreadMessageId: null, throughMessageId: null },
        };
      }
      case "agent:send-message": {
        const agentId = String(inner.agentId || payload.agentId || defaultAgentId);
        const text = String(inner.text || payload.text || "").trim();
        const agent = agents.get(agentId) ?? agents.get(defaultAgentId) ?? agents.values().next().value;
        if (!agent) throw new Error("No DevSpace agent initialized");
        const msgId = `msg-${randomUUID()}`;
        const deliveryId = `del-${randomUUID()}`;
        const createdAt = nowIso();
        const userMsg: StoredMessage = {
          id: msgId,
          author: "user",
          source: "user",
          text,
          createdAt,
          status: "completed",
        };
        agent.messages.push(userMsg);
        agent.revision += 1;
        agent.updatedAt = createdAt;
        agent.preview = text.slice(0, 120);
        emitConversation(agent);
        void runAssistantTurn(agent, text);
        return {
          messageId: msgId,
          deliveries: [
            {
              id: deliveryId,
              recipientAgentId: agent.id,
              status: "completed",
              position: null,
            },
          ],
        };
      }
      case "agent:create": {
        const id = `agent-${randomUUID()}`;
        const name = String(inner.name || "New Bot").trim() || "New Bot";
        const created: StoredAgent = {
          id,
          name,
          title: String(inner.title || "DevSpace Bot"),
          description: String(inner.description || ""),
          notifications: true,
          provider: String(inner.provider || "claude"),
          model: String(inner.model || DEVSPACE_BOT_MODEL),
          reasoningEffort: "low",
          access: "full",
          computerUse: false,
          threadId: `thread-${id}`,
          workspacePath: headless.agent.workspacePath,
          preview: "No messages yet",
          updatedAt: nowIso(),
          avatarSeed: String(inner.avatarSeed || id),
          avatarHue: typeof inner.avatarHue === "string" ? inner.avatarHue : null,
          avatarUrl: null,
          additionalFolders: config.workspacesDir ? [config.workspacesDir] : [],
          revision: 0,
          messages: [],
        };
        agents.set(id, created);
        await persist();
        emitScoped({ type: "agents-changed", agents: [...agents.values()].map(serializeAgent) });
        return serializeAgent(created);
      }
      case "agent:list-installed-skills": {
        const skills = config.workspacesDir
          ? await listDevSpaceSkills(config.workspacesDir, config.skillsDir, environment).catch(() => [])
          : [];
        return skills.map((s) => ({
          skillId: s.slug,
          slug: s.slug,
          name: s.slug,
          description:
            s.body
              .split("\n")
              .find((l) => l.trim().length > 0)
              ?.slice(0, 140) || "DevSpace workspace skill",
          installedVersion: 1,
          availableVersion: 1,
          enabled: true,
          state: "installed",
          origin: "managed",
        }));
      }
      case "agent:get-sidebar-layout":
        return {
          revision: Date.now(),
          sections: [],
          order: ["people", "unassigned"],
          agentAssignments: {},
          agentOrder: [],
        };
      case "agent:sidebar-pins:get":
        return { items: [], folderItems: [], updatedAt: null };
      case "agent:list-queue":
        return { agentId: String(inner.agentId || defaultAgentId), deliveries: [] };
      case "agent:list-waits":
        return { agentId: String(inner.agentId || defaultAgentId), waits: [] };
      case "agent:tasks:list":
        return { agentId: String(inner.agentId || defaultAgentId), tasks: [], limit: 4 };
      case "agent:tasks:reads":
        return [];
      case "agent:follow-ups:status":
        return { ready: false };
      case "agent:routine-calendar":
        return { routines: [], runs: [] };
      case "agent:get-member-message-stats":
        return { firstSentAt: null, sentCount: 0 };
      case "agent:hidden:list":
        return { agents: [] };
      case "agent:notification-levels:list":
        return { server: null, agents: [] };
      case "agent:list-conversation-reads": {
        const reads: Record<string, { unreadCount: number; firstUnreadMessageId: null; throughMessageId: null }> = {};
        for (const a of agents.values()) {
          reads[a.id] = { unreadCount: 0, firstUnreadMessageId: null, throughMessageId: null };
        }
        return reads;
      }
      case "agent:mark-conversation-read":
      case "agent:mark-conversation-unread":
        return { unreadCount: 0, firstUnreadMessageId: null, throughMessageId: null };
      case "agent:list-pinned-messages":
        return { agentId: String(inner.agentId || defaultAgentId), pins: [] };
      case "agent:proactive-assistance:list":
        return {
          revision: 0,
          settings: {
            agentId: null,
            selection: null,
            frequency: "normal",
            contact: false,
            allowUnpriced: false,
            dailyLimitCents: null,
            reservePercent: 0,
          },
          choices: [],
          routines: [],
          offers: [],
          stopped: [],
          ratings: [],
          quiet: [],
          lastCheckedAt: null,
          nextCheckAt: null,
          issue: null,
          pending: 0,
          usage: {
            reviews: 0,
            investigations: 0,
            tokens: 0,
            unknown: 0,
            costMicros: 0,
            reservedMicros: 0,
            resetAt: nowIso(),
          },
          account: null,
        };
      case "vault:list":
        return { status: "ready", items: [], agentScope: true, cardLimits: true, cardPayments: [] };
      case "password-managers:list":
        return [];
      case "provider-runtimes:get-status":
        return {
          revision: 1,
          providers: {
            claude: { phase: "ready", progress: null, message: null, version: "devspace", availableVersion: null },
            codex: { phase: "ready", progress: null, message: null, version: "devspace", availableVersion: null },
            grok: { phase: "not-downloaded", progress: null, message: null, version: null, availableVersion: null },
            opencode: { phase: "not-downloaded", progress: null, message: null, version: null, availableVersion: null },
          },
        };
      case "credits:get-state":
        return { status: "unavailable", balanceUsd: null };
      case "notifications:get-preference":
        return { enabled: false, sound: false };
      case "update:get-preference":
        return { autoCheck: false, channel: "stable" };
      case "update:get-status":
        return {
          state: "idle",
          version: "0.96.5-devspace",
          availableVersion: null,
          progress: null,
          error: null,
          idleRestart: null,
        };
      case "browser:get-control-state":
        return { attached: false, activeTabId: null, tabs: [], visible: false };
      case "browser:get-display-state":
        return { visible: false, bounds: null };
      case "storage:get-disk":
        return { freeBytes: 0, totalBytes: 0 };
      case "storage:get-machine-metrics":
        return {
          diskUsedBytes: 0,
          diskFreeBytes: 0,
          diskTotalBytes: 0,
          memoryAvailableBytes: 0,
          memoryTotalBytes: 0,
          cpuPercent: 0,
          cpuMillicores: 1000,
          checkedAt: nowIso(),
        };
      case "email:overview":
        return {
          accounts: [],
          defaultAccountId: null,
          folders: [],
          tags: [],
          rules: [],
          domainRules: [],
          order: { tags: [], folders: [] },
          sync: [],
        };
      case "email:settings":
        return { enabled: false };
      case "crm:settings":
        return { enabled: false };
      case "dynamic-island:get-preference":
        return { enabled: false };
      case "dynamic-island:get-built-in-display-geometry":
        return null;
      case "local-servers:recovery-available":
        return { available: false };
      case "github-connector:status":
        return {
          available: true,
          state: "disconnected",
          login: null,
          avatarUrl: null,
          userCode: null,
          verificationUri: null,
          error: null,
          accounts: [],
        };
      case "bitwarden-connector:status":
        return { connected: false, connecting: false, serverUrl: null, error: null };
      case "onepassword-connector:status":
        return {
          state: "disconnected",
          setup: { cli: "checking", cliVersion: null, canInstall: false, appIntegration: null },
          accounts: [],
          vaultNames: [],
          loginCount: null,
          error: null,
        };
      case "near-wallet:status":
        return {
          state: "signed-out",
          account: null,
          balances: [],
          depositAssets: [],
          allAgents: true,
          agentIds: [],
          rules: [],
          payments: [],
          signing: null,
          ownerBackup: null,
          error: null,
        };
      case "messaging:get-discord-overview":
      case "messaging:get-slack-overview":
      case "messaging:get-telegram-overview":
      case "messaging:get-whatsapp-agent-overview":
        return { connections: [] };
      case "messaging:get-whatsapp-overview":
        return { connections: [], accounts: [], keepsOrchestrator: true };
      default: {
        if (
          /:list($|:)|-list$|^list-/.test(channel) ||
          channel.includes(":list-") ||
          channel.endsWith(".list") ||
          channel === "agent:list-conversation-reads" ||
          channel === "agent:list-pinned-messages" ||
          channel === "agent:list-routines" ||
          channel === "agent:hidden:list" ||
          channel === "agent:notification-levels:list" ||
          channel === "agent:proactive-assistance:list" ||
          channel === "agent:channels:list" ||
          channel === "agent:channel-threads:list"
        ) {
          return [];
        }
        return null;
      }
    }
  };

  return {
    invoke,
    notifyOpen(open) {
      ensureAgents();
      broadcast("devspace:open", [open]);
    },
  };
}
