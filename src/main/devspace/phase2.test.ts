import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startStandInG3Code } from "../../../scripts/devspace/stand-in-g3code";
import { type DevSpaceBridge, startDevSpaceBridge } from "./bridge";
import { type DevSpaceConfig, type DevSpaceMcpServer, readDevSpaceConfig } from "./config";
import { pidAlive, stopDevSpaceInstance } from "./instance";
import { readJsonText } from "./json";
import { loadDevSpaceMcpServers } from "./mcp";
import { prepareDevSpacePersonalHome } from "./personal-home";
import { mergeDevSpaceProviderEnvironment } from "./provider-environment";
import { assertDevSpaceRelease, DEVSPACE_RELEASE } from "./release";
import { startDevSpaceStatus, writeDevSpaceStatus } from "./status";
import { callDevSpaceWorkspaceTool } from "./workspace";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "openbot-devspace-phase2-"));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function config(extra: NodeJS.ProcessEnv = {}): DevSpaceConfig {
  const value = readDevSpaceConfig({
    OPENBOT_DEVSPACE: "1",
    DEVSPACE_EXECUTION_MODE: "remote",
    DEVSPACE_TOKEN: "pooled-user-token",
    DEVSPACE_AI_PROXY_URL: "https://proxy.example",
    ...extra,
  });
  if (!value) throw new Error("DevSpace is disabled.");
  return value;
}

async function g3(options: { asleep?: boolean; sse?: boolean } = {}) {
  const server = await startStandInG3Code({ token: "scoped-g3-token", ...options });
  cleanups.push(() => server.close());
  return server;
}

async function bridge(value: DevSpaceConfig): Promise<DevSpaceBridge> {
  const result = await startDevSpaceBridge(value);
  cleanups.push(() => result.close());
  return result;
}

async function rpc(server: DevSpaceMcpServer, method: string, params: unknown = {}) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...Object.fromEntries(server.headers.map((header) => [header.key, header.value])),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = readJsonText(await response.text());
  if (!body || !isDynamicRecord(body.result)) throw new Error(`MCP ${method} failed.`);
  return body.result;
}

function server(value: DevSpaceBridge, name: string): DevSpaceMcpServer {
  const found = value.servers.find((item) => item.name === name);
  if (!found) throw new Error(`Missing server ${name}.`);
  return found;
}

describe("DevSpace execution modes", () => {
  it("locks remote mode to the DevSpace proxy", () => {
    const env = {
      OPENBOT_DEVSPACE: "1",
      DEVSPACE_EXECUTION_MODE: "remote",
      DEVSPACE_TOKEN: "pooled-user-token",
      DEVSPACE_AI_PROXY_URL: "https://proxy.example",
    };
    expect(readDevSpaceConfig(env)).toMatchObject({
      executionMode: "remote",
      subscription: "pooled",
      subscriptionLocked: true,
      workspacesDir: "/workspaces",
    });
    expect(
      mergeDevSpaceProviderEnvironment(
        "claude",
        { ANTHROPIC_BASE_URL: "https://other.example", ANTHROPIC_API_KEY: "other", CLAUDE_CODE_USE_BEDROCK: "1" },
        env,
      ),
    ).toMatchObject({
      ANTHROPIC_BASE_URL: "https://proxy.example/anthropic",
      ANTHROPIC_AUTH_TOKEN: "pooled-user-token",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_USE_BEDROCK: "",
    });
    expect(mergeDevSpaceProviderEnvironment("codex", { OPENAI_API_KEY: "other" }, env)).toEqual({
      OPENAI_BASE_URL: "https://proxy.example/codex/v1",
      OPENAI_API_KEY: "pooled-user-token",
    });
  });

  it("uses personal credentials in local mode without a DevSpace proxy", () => {
    const env = {
      OPENBOT_DEVSPACE: "1",
      DEVSPACE_EXECUTION_MODE: "local",
      DEVSPACE_USER_HOME: "/home/person",
      DEVSPACE_AI_PROXY_URL: "https://proxy.example",
      DEVSPACE_TOKEN: "pooled-user-token",
      ANTHROPIC_API_KEY: "personal-claude-key",
      OPENAI_API_KEY: "personal-codex-key",
    };
    expect(readDevSpaceConfig(env)).toMatchObject({
      executionMode: "local",
      subscription: "personal",
      subscriptionLocked: false,
      proxyBase: "",
      workspacesDir: "/home/person/DevSpace/workspaces",
      g3: null,
    });
    expect(mergeDevSpaceProviderEnvironment("claude", {}, env)).toEqual({
      ANTHROPIC_API_KEY: "personal-claude-key",
    });
    expect(mergeDevSpaceProviderEnvironment("codex", { OPENAI_API_KEY: "saved-key" }, env)).toEqual({
      OPENAI_API_KEY: "saved-key",
    });
    expect(
      mergeDevSpaceProviderEnvironment("claude", {}, { OPENBOT_DEVSPACE: "1", DEVSPACE_EXECUTION_MODE: "local" }),
    ).toEqual({});
  });

  it("rejects invalid or conflicting configuration and ignores it when disabled", () => {
    expect(() => config({ DEVSPACE_EXECUTION_MODE: "other" })).toThrow("DEVSPACE_EXECUTION_MODE");
    expect(() => config({ DEVSPACE_SUBSCRIPTION_MODE: "personal" })).toThrow("do not match");
    expect(() => config({ OPENBOT_DEVSPACE_PROXY_BASE: "https://different.example" })).toThrow("do not match");
    expect(() => config({ DEVSPACE_AI_PROXY_URL: "" })).toThrow("DEVSPACE_AI_PROXY_URL is missing.");
    expect(() => config({ DEVSPACE_G3CODE_MCP_URL: "file:///tmp/mcp" })).toThrow("DEVSPACE_G3CODE_MCP_URL");
    expect(() => config({ DEVSPACE_WORKSPACES_DIR: "relative" })).toThrow("absolute path");
    expect(() =>
      readDevSpaceConfig({
        OPENBOT_DEVSPACE: "1",
        DEVSPACE_EXECUTION_MODE: "local",
        DEVSPACE_G3CODE_MCP_URL: "https://remote.example/mcp",
        DEVSPACE_G3CODE_MCP_TOKEN: "token",
      }),
    ).toThrow("loopback");
    expect(readDevSpaceConfig({ DEVSPACE_EXECUTION_MODE: "other" })).toBeNull();
  });

  it("reads a JSON configuration file with environment overrides", () => {
    const root = directory();
    const file = join(root, "config.json");
    writeFileSync(file, JSON.stringify({ executionMode: "local", workspacesDir: join(root, "files") }));
    const env = { OPENBOT_DEVSPACE: "1", DEVSPACE_OPENBOT_CONFIG: file };
    expect(readDevSpaceConfig(env)).toMatchObject({ executionMode: "local", workspacesDir: join(root, "files") });
    expect(readDevSpaceConfig({ ...env, DEVSPACE_WORKSPACES_DIR: root })?.workspacesDir).toBe(root);
    writeFileSync(file, JSON.stringify({ token: "do-not-store-here" }));
    expect(() => readDevSpaceConfig(env)).toThrow("unknown setting");
  });

  it("connects personal sign-ins only in local mode and removes those links in remote mode", () => {
    const root = directory();
    const personal = join(root, "personal");
    const isolated = join(root, "isolated");
    const userData = join(isolated, ".config", "OpenBot");
    mkdirSync(join(personal, ".claude"), { recursive: true });
    mkdirSync(join(personal, ".codex"), { recursive: true });
    mkdirSync(userData, { recursive: true });
    writeFileSync(join(personal, ".claude.json"), "{}");
    const local = readDevSpaceConfig({
      OPENBOT_DEVSPACE: "1",
      DEVSPACE_EXECUTION_MODE: "local",
      DEVSPACE_USER_HOME: personal,
    });
    if (!local) throw new Error("Missing local configuration.");
    prepareDevSpacePersonalHome(local, userData, {}, isolated);
    expect(readlinkSync(join(isolated, ".claude"))).toBe(join(personal, ".claude"));
    expect(readlinkSync(join(isolated, ".codex"))).toBe(join(personal, ".codex"));
    prepareDevSpacePersonalHome(config(), userData, {}, isolated);
    expect(existsSync(join(isolated, ".claude"))).toBe(false);
    expect(existsSync(join(personal, ".claude"))).toBe(true);
  });
});

describe("DevSpace MCP connections", () => {
  it("accepts the DevSpace gateway configuration and scopes its token", async () => {
    const root = directory();
    const file = join(root, "mcp.json");
    const write = (url: string) =>
      writeFileSync(
        file,
        JSON.stringify({
          servers: [
            {
              name: "devspace",
              transport: "streamable-http",
              url,
              headers: { Authorization: ["Bearer ", "$", "{DEVSPACE_TOKEN}"].join("") },
            },
          ],
        }),
      );
    write("https://gateway.example/mcp");
    const value = config({ DEVSPACE_MCP_CONFIG: file, DEVSPACE_MCP_GATEWAY_URL: "https://gateway.example/mcp" });
    const loaded = await loadDevSpaceMcpServers(value);
    expect(loaded[0]?.headers).toEqual([{ key: "Authorization", value: "Bearer pooled-user-token" }]);
    write("https://third-party.example/mcp");
    await expect(loadDevSpaceMcpServers(value)).rejects.toThrow("cannot use the DevSpace token placeholder");
  });

  it("wakes remote G3 Code only on a tool call and dispatches parallel worktree threads", async () => {
    const remote = await g3({ asleep: true, sse: true });
    const root = directory();
    const value = config({
      DEVSPACE_G3CODE_MCP_URL: remote.url,
      DEVSPACE_G3CODE_MCP_TOKEN: "scoped-g3-token",
      DEVSPACE_G3CODE_WAKE_URL: remote.wakeUrl,
      DEVSPACE_WORKSPACES_DIR: root,
    });
    const local = await bridge(value);
    const coding = server(local, "g3code");
    expect(JSON.stringify(local.servers)).not.toContain("scoped-g3-token");
    expect(JSON.stringify(local.servers)).not.toContain("pooled-user-token");

    await rpc(coding, "initialize", { protocolVersion: "2025-06-18" });
    const listed = await rpc(coding, "tools/list");
    const names = Array.isArray(listed.tools)
      ? listed.tools.flatMap((tool) => (isDynamicRecord(tool) && isString(tool.name) ? [tool.name] : []))
      : [];
    expect(names).toEqual([
      "list_threads",
      "create_thread",
      "create_parallel_threads",
      "send_prompt",
      "get_thread_status",
    ]);
    await rpc(server(local, "devspace_workspace"), "tools/call", {
      name: "write_file",
      arguments: { path: "project/readme.md", content: "hello" },
    });
    expect(readFileSync(join(root, "project", "readme.md"), "utf8")).toBe("hello");
    expect(remote.requests).toBe(0);

    const parallel = await rpc(coding, "tools/call", {
      name: "create_parallel_threads",
      arguments: {
        threads: [
          { project: "project", prompt: "First task" },
          { project: "project", prompt: "Second task" },
        ],
      },
    });
    expect(parallel.isError).not.toBe(true);
    expect(remote.wakes).toBe(1);
    expect(remote.calls).toHaveLength(2);
    expect(remote.calls.every((call) => call.name === "create_thread" && call.arguments.worktree === true)).toBe(true);

    await rpc(coding, "tools/call", { name: "send_prompt", arguments: { threadId: "thread-1", prompt: "Continue" } });
    await rpc(coding, "tools/call", { name: "get_thread_status", arguments: { threadId: "thread-1" } });
    await rpc(coding, "tools/call", { name: "list_threads", arguments: {} });
    expect(remote.calls.map((call) => call.name)).toEqual([
      "create_thread",
      "create_thread",
      "send_prompt",
      "get_thread_status",
      "list_threads",
    ]);

    remote.sleep();
    const again = await rpc(coding, "tools/call", { name: "list_threads", arguments: {} });
    expect(again.isError).not.toBe(true);
    expect(remote.wakes).toBe(2);
    expect(remote.unauthorized).toBe(0);
  });

  it("uses a wake-on-demand MCP URL and connects to a local sidecar without waking", async () => {
    const remote = await g3({ asleep: true });
    const value = config({
      DEVSPACE_G3CODE_MCP_URL: remote.url,
      DEVSPACE_G3CODE_MCP_TOKEN: "scoped-g3-token",
      DEVSPACE_G3CODE_WAKE_TIMEOUT_MS: "2000",
      DEVSPACE_WORKSPACES_DIR: directory(),
    });
    const remoteBridge = await bridge(value);
    setTimeout(() => remote.wake(), 100);
    const result = await rpc(server(remoteBridge, "g3code"), "tools/call", {
      name: "create_thread",
      arguments: { project: "project", prompt: "Single task" },
    });
    expect(result.isError).not.toBe(true);
    expect(remote.wakes).toBe(0);

    const localValue = readDevSpaceConfig({
      OPENBOT_DEVSPACE: "1",
      DEVSPACE_EXECUTION_MODE: "local",
      DEVSPACE_G3CODE_MCP_URL: remote.url,
      DEVSPACE_G3CODE_MCP_TOKEN: "scoped-g3-token",
      DEVSPACE_G3CODE_WAKE_URL: remote.wakeUrl,
      DEVSPACE_WORKSPACES_DIR: directory(),
    });
    if (!localValue) throw new Error("Missing local configuration.");
    expect(localValue.g3?.wakeUrl).toBe("");
    const localBridge = await bridge(localValue);
    await rpc(server(localBridge, "g3code"), "tools/call", { name: "list_threads", arguments: {} });
    expect(remote.wakes).toBe(0);
    expect(remote.calls.map((call) => call.name)).toEqual(["create_thread", "list_threads"]);
  });

  it("rejects unauthenticated bridge requests and reports rejected G3 Code tokens", async () => {
    const remote = await g3();
    const value = config({
      DEVSPACE_G3CODE_MCP_URL: remote.url,
      DEVSPACE_G3CODE_MCP_TOKEN: "wrong-token",
      DEVSPACE_WORKSPACES_DIR: directory(),
    });
    const local = await bridge(value);
    const coding = server(local, "g3code");
    expect((await fetch(coding.url, { method: "POST", body: "{}" })).status).toBe(401);
    const browser = await fetch(coding.url, {
      method: "POST",
      headers: {
        origin: "https://example.com",
        ...Object.fromEntries(coding.headers.map((header) => [header.key, header.value])),
      },
      body: "{}",
    });
    expect(browser.status).toBe(403);
    const result = await rpc(coding, "tools/call", { name: "list_threads", arguments: {} });
    expect(result.isError).toBe(true);
    expect(remote.calls).toHaveLength(0);
    expect(remote.unauthorized).toBe(1);
  });

  it("edits shared files and refuses paths outside the workspace", async () => {
    const root = directory();
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    writeFileSync(join(root, "outside.txt"), "outside");
    symlinkSync(join(root, "outside.txt"), join(workspace, "link.txt"));
    await callDevSpaceWorkspaceTool(workspace, "write_file", { path: "a.txt", content: "one two" });
    await callDevSpaceWorkspaceTool(workspace, "edit_file", { path: "a.txt", oldText: "two", newText: "three" });
    expect((await callDevSpaceWorkspaceTool(workspace, "read_file", { path: "a.txt" })).content[0]?.text).toBe(
      "one three",
    );
    await expect(callDevSpaceWorkspaceTool(workspace, "read_file", { path: "../outside.txt" })).rejects.toThrow(
      "outside",
    );
    await expect(callDevSpaceWorkspaceTool(workspace, "read_file", { path: "link.txt" })).rejects.toThrow("outside");
    await expect(
      callDevSpaceWorkspaceTool(workspace, "write_file", { path: ".git/config", content: "bad" }),
    ).rejects.toThrow(".git");
  });
});

describe("DevSpace release and shutdown", () => {
  it("matches the package version and refuses a different requested release", () => {
    const pkg = readJsonText(readFileSync(join(import.meta.dirname, "../../../package.json"), "utf8"));
    expect(pkg?.version).toBe(DEVSPACE_RELEASE.upstreamVersion);
    expect(() => assertDevSpaceRelease(DEVSPACE_RELEASE.version)).not.toThrow();
    expect(() => assertDevSpaceRelease("0.0.1")).toThrow("DevSpace expected Devsist");
  });

  it("clears the stopped status and does not overwrite another instance", () => {
    const root = directory();
    const path = join(root, "devspace-status-v1.json");
    vi.stubEnv("OPENBOT_DEVSPACE", "1");
    vi.stubEnv("DEVSPACE_EXECUTION_MODE", "local");
    vi.stubEnv("OPENBOT_DEVSPACE_STATUS_FILE", path);
    const options = {
      userDataPath: root,
      ready: () => true,
      inUse: () => false,
      agentCount: () => 1,
      nextRoutineDueAt: () => "2027-01-01T00:00:00.000Z",
      onError: (error: unknown) => {
        throw error;
      },
    };
    const stop = startDevSpaceStatus(options);
    expect(readJsonText(readFileSync(path, "utf8"))).toMatchObject({
      running: true,
      displayName: "Devsist",
      brandSlug: "devsist",
      pid: process.pid,
      version: DEVSPACE_RELEASE.version,
      executionMode: "local",
    });
    stop();
    stop();
    expect(readJsonText(readFileSync(path, "utf8"))).toMatchObject({
      running: false,
      displayName: "Devsist",
      brandSlug: "devsist",
      ready: false,
      pid: null,
      updatedAt: null,
      nextRoutineDueAt: "2027-01-01T00:00:00.000Z",
      version: DEVSPACE_RELEASE.version,
    });

    const stopOld = startDevSpaceStatus(options);
    writeDevSpaceStatus(path, {
      ready: true,
      idle: true,
      inUse: false,
      running: true,
      pid: process.pid + 1,
      agentCount: 1,
      nextRoutineDueAt: null,
      updatedAt: new Date().toISOString(),
    });
    stopOld();
    expect(readJsonText(readFileSync(path, "utf8"))).toMatchObject({ running: true, pid: process.pid + 1 });
  });

  it("sends one graceful signal to the main process instead of its whole process group", async () => {
    const root = directory();
    const userData = join(root, ".config", "OpenBot");
    const statusFile = join(userData, "devspace-status-v1.json");
    const marker = join(root, "signals.txt");
    // The parent forwards SIGTERM, as electron-vite preview does.
    const childScript = join(root, "child.cjs");
    const parentScript = join(root, "parent.cjs");
    writeFileSync(
      childScript,
      [
        'const fs = require("fs");',
        "let count = 0;",
        'process.on("SIGTERM", () => {',
        "  count += 1;",
        '  fs.appendFileSync(process.env.TEST_MARKER, "child" + String.fromCharCode(10));',
        "  if (count > 1) process.exit(2);",
        "  setTimeout(() => {",
        "    fs.writeFileSync(process.env.TEST_STATUS, JSON.stringify({",
        "      ready: false, idle: false, inUse: false, running: false, pid: null,",
        "      agentCount: 1, nextRoutineDueAt: null, updatedAt: null, stoppedAt: new Date().toISOString()",
        "    }));",
        "    process.exit(0);",
        "  }, 100);",
        "});",
        "fs.mkdirSync(process.env.TEST_USER_DATA, { recursive: true });",
        "fs.writeFileSync(process.env.TEST_STATUS, JSON.stringify({",
        "  ready: true, idle: true, inUse: false, running: true, pid: process.pid,",
        "  agentCount: 1, nextRoutineDueAt: null, updatedAt: new Date().toISOString()",
        "}));",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    writeFileSync(
      parentScript,
      [
        'const { spawn } = require("child_process");',
        'const child = spawn(process.execPath, [process.env.TEST_CHILD, process.argv[2]], { stdio: "ignore" });',
        'process.on("SIGTERM", () => child.kill("SIGTERM"));',
        'child.on("exit", (code) => process.exit(code ?? 1));',
      ].join("\n"),
    );
    const parent = spawn(process.execPath, [parentScript, `--user-data-dir=${userData}`], {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        TEST_MARKER: marker,
        TEST_STATUS: statusFile,
        TEST_USER_DATA: userData,
        TEST_CHILD: childScript,
      },
    });
    cleanups.push(() => {
      if (parent.pid && pidAlive(parent.pid)) {
        try {
          process.kill(-parent.pid, "SIGKILL");
        } catch {
          parent.kill("SIGKILL");
        }
      }
    });
    await vi.waitFor(() => expect(existsSync(statusFile)).toBe(true));
    const exited = new Promise<number | null>((resolve) => parent.once("exit", (code) => resolve(code)));
    expect(
      await stopDevSpaceInstance({ dataRoot: root, userData, pidFile: join(root, "openbot.pid"), statusFile }),
    ).toBe(true);
    expect(await exited).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe(`child${String.fromCharCode(10)}`);
    expect(readJsonText(readFileSync(statusFile, "utf8"))).toMatchObject({
      running: false,
      pid: null,
      updatedAt: null,
    });
  });
});
