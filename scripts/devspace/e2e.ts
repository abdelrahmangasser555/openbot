import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { chromium } from "playwright-core";
import { DEVSPACE_ASSISTANT_APP_NAME } from "../../src/main/devspace/brand";
import { stopDevSpaceInstance } from "../../src/main/devspace/instance";
import { readJsonText } from "../../src/main/devspace/json";
import { withoutElectronRuntimeFlags } from "../electron-spawn-env";
import { packageCommand, resolvePackageBin } from "../package-bin";
import { ensureDevSpacePaths, resolveDevSpacePaths } from "./paths";
import { startStandInMcp } from "./stand-in-mcp";
import { startStandInProxy } from "./stand-in-proxy";

const projectRoot = resolve(import.meta.dirname, "../..");
const OUT = resolve(projectRoot, ".openbot-build/devspace-e2e");
const TOKEN = "devspace-stand-in-token";
const DEBUG_PORT = 9334;

interface MemorySample {
  rssMb: number;
  pssMb: number;
}

async function sampleElectronMemory(marker: string): Promise<MemorySample> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);
  const { stdout } = await execFileAsync("ps", ["-eo", "pid,ppid,rss,cmd"]);
  const rows = stdout
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const parts = line.trim().split(/\s+/, 4);
      if (parts.length < 4) return [];
      const pid = parts[0] ?? "";
      const ppid = parts[1] ?? "";
      const rssKb = Number(parts[2]);
      const cmd = line.slice(line.indexOf(parts[3] ?? ""));
      if (!pid || !Number.isFinite(rssKb)) return [];
      return [{ pid, ppid, rssKb, cmd }];
    });
  const owned = new Set(rows.filter((row) => row.cmd.includes(marker)).map((row) => row.pid));
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (owned.has(row.pid) || !owned.has(row.ppid)) continue;
      owned.add(row.pid);
      grew = true;
    }
  }
  let rss = 0;
  let pss = 0;
  for (const row of rows) {
    if (!owned.has(row.pid)) continue;
    if (row.cmd.includes("electron-vite")) continue;
    rss += row.rssKb;
    try {
      const rollup = readFileSync(`/proc/${row.pid}/smaps_rollup`, "utf8");
      const match = /^Pss:\s+(\d+)/m.exec(rollup);
      if (match) pss += Number(match[1]);
    } catch {
      pss += row.rssKb;
    }
  }
  return { rssMb: rss / 1024, pssMb: pss / 1024 };
}

async function waitFor<T>(
  label: string,
  limitMs: number,
  read: () => T | null | undefined | false,
  detail?: () => string,
): Promise<T> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) {
      const extra = detail?.() ?? "";
      throw new Error(extra ? `Timed out waiting for ${label}. ${extra}` : `Timed out waiting for ${label}.`);
    }
    await delay(250);
  }
}

interface StatusFile {
  ready: boolean;
  idle: boolean;
  agentCount: number;
}

function agentsFrom(value: object | string | number | boolean | null | undefined): { id: string; name: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isDynamicRecord(item) || !isString(item.id)) return [];
    return [{ id: item.id, name: isString(item.name) ? item.name : "" }];
  });
}

function readStatus(path: string): StatusFile | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!isDynamicRecord(parsed) || typeof parsed.ready !== "boolean" || typeof parsed.agentCount !== "number")
      return null;
    return {
      ready: parsed.ready,
      idle: parsed.idle === true,
      agentCount: parsed.agentCount,
    };
  } catch {
    return null;
  }
}

function bundledClaude(): string | null {
  const path = join(
    projectRoot,
    "node_modules",
    "@anthropic-ai",
    `claude-agent-sdk-${process.platform}-${process.arch}`,
    "claude",
  );
  return existsSync(path) ? path : null;
}

const launchHome = process.env.HOME ?? homedir();
const launchDisplay = process.env.DISPLAY ?? ":1";
const launchXauthority = process.env.XAUTHORITY || join(launchHome, ".Xauthority");

async function launch(paths: ReturnType<typeof resolveDevSpacePaths>, extra: NodeJS.ProcessEnv) {
  const executable = resolvePackageBin(projectRoot, "electron-vite");
  const { command, args } = packageCommand(executable, ["preview", "--", `--user-data-dir=${paths.userData}`]);
  const child = spawn(command, args, {
    cwd: projectRoot,
    env: {
      ...withoutElectronRuntimeFlags(process.env),
      ...extra,
      HOME: paths.home,
      DISPLAY: launchDisplay,
      XAUTHORITY: launchXauthority,
      OPENBOT_APP_VARIANT: "preview",
      OPENBOT_DEVSPACE: extra.OPENBOT_DEVSPACE ?? "1",
      OPENBOT_DEVSPACE_DATA: paths.dataRoot,
      OPENBOT_DEVSPACE_STATUS_FILE: paths.statusFile,
      OPENBOT_DEV_REMOTE_DEBUGGING_PORT: String(DEBUG_PORT),
      OPENBOT_DEV_REMOTE_ROLE: "host",
      OPENBOT_AUTH_API_URL: process.env.OPENBOT_AUTH_API_URL ?? "http://127.0.0.1:3100",
      ...(bundledClaude() ? { OPENBOT_CLAUDE_PATH: bundledClaude() ?? "" } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let log = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    log = `${log}${chunk.toString("utf8")}`.slice(-8_000);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    log = `${log}${chunk.toString("utf8")}`.slice(-8_000);
  });
  launched.push(child);
  return { child, log: () => log };
}

async function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await stopDevSpaceInstance(paths);
  const deadline = Date.now() + 30_000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await delay(200);
  if (child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

function assertStopped(): void {
  const value = readJsonText(readFileSync(paths.statusFile, "utf8"));
  if (value?.running !== false || value.pid !== null || value.updatedAt !== null)
    throw new Error("A clean stop did not clear the running status.");
}

async function connectPage() {
  const deadline = Date.now() + 60_000;
  let lastError = "";
  for (;;) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${DEBUG_PORT}`);
      const pages = browser.contexts().flatMap((context) => context.pages());
      const ranked = [];
      for (const item of pages) {
        const size = await item.evaluate(
          "({ width: window.innerWidth, height: window.innerHeight, text: document.body ? document.body.innerText.slice(0, 80) : '' })",
        );
        const record = isDynamicRecord(size) ? size : {};
        ranked.push({
          page: item,
          width: typeof record.width === "number" ? record.width : 0,
          height: typeof record.height === "number" ? record.height : 0,
          url: item.url(),
        });
      }
      writeFileSync(
        join(OUT, "pages.json"),
        `${JSON.stringify(
          ranked.map(({ width, height, url }) => ({ width, height, url })),
          null,
          2,
        )}\n`,
      );
      ranked.sort((left, right) => right.width * right.height - left.width * left.height);
      const page = ranked[0]?.page;
      if (!page) {
        await browser.close();
        throw new Error(`The ${DEVSPACE_ASSISTANT_APP_NAME} window is missing.`);
      }
      await page.waitForFunction("document.body && document.body.innerText.length > 20", null, { timeout: 30_000 });
      return { browser, page };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (Date.now() > deadline) throw new Error(lastError);
      await delay(250);
    }
  }
}

async function captureDesktop(name: string): Promise<void> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);
  await execFileAsync("ffmpeg", [
    "-y",
    "-f",
    "x11grab",
    "-video_size",
    "1920x1200",
    "-i",
    `${process.env.DISPLAY ?? ":1"}.0`,
    "-frames:v",
    "1",
    join(OUT, name),
  ]);
}

mkdirSync(OUT, { recursive: true });
const root = await mkdtemp(join(tmpdir(), "openbot-devspace-"));
process.env.OPENBOT_DEVSPACE_DATA = root;
const paths = resolveDevSpacePaths(root);
ensureDevSpacePaths(paths);

const proxy = await startStandInProxy({ token: TOKEN });
const mcp = await startStandInMcp({ token: TOKEN });
const mcpConfig = join(root, "mcp.json");
writeFileSync(
  mcpConfig,
  `${JSON.stringify(
    {
      servers: [
        {
          name: "harness",
          transport: "http",
          url: mcp.url,
          internal: true,
        },
      ],
    },
    null,
    2,
  )}\n`,
);

const launched: ReturnType<typeof spawn>[] = [];

const extra = {
  OPENBOT_DEVSPACE: "1",
  OPENBOT_DEVSPACE_TOKEN: TOKEN,
  OPENBOT_DEVSPACE_PROXY_BASE: proxy.baseUrl,
  OPENBOT_DEVSPACE_MCP_CONFIG: mcpConfig,
};

const report = {
  proxy: proxy.baseUrl,
  mcp: mcp.url,
  dataRoot: root,
  passed: false,
  error: "",
  idleMemory: { rssMb: 0, pssMb: 0 },
  workingMemory: { rssMb: 0, pssMb: 0 },
  firstStatus: { ready: false, idle: false, agentCount: 0 },
  restartStatus: { ready: false, idle: false, agentCount: 0 },
  agents: [{ id: "", name: "" }].slice(0, 0),
  agentsAfterRestart: [{ id: "" }].slice(0, 0),
  mcpCalls: [{ name: "" }].slice(0, 0),
  proxyPaths: [""].slice(0, 0),
  allowanceStatus: 0,
  codexStatus: 0,
  codexUnauthorized: 0,
};

try {
  const first = await launch(paths, extra);
  await waitFor("ready", 120_000, () => readStatus(paths.statusFile)?.ready === true, first.log);
  const idleMemory = await sampleElectronMemory(paths.userData);
  report.idleMemory = idleMemory;
  const status = readStatus(paths.statusFile);
  if (status) report.firstStatus = status;
  if (status?.agentCount !== 1) throw new Error(`Expected one bot, got ${String(status?.agentCount)}.`);
  const secondStart = spawn("bun", ["scripts/devspace/start.ts"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      ...extra,
      OPENBOT_DEVSPACE_DATA: paths.dataRoot,
      OPENBOT_DEVSPACE_STATUS_FILE: paths.statusFile,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const secondStartCode = await new Promise<number>((resolve) => {
    secondStart.on("exit", (code) => resolve(code ?? 1));
  });
  if (secondStartCode === 0) throw new Error("A second start did not refuse.");
  if (readStatus(paths.statusFile)?.ready !== true) throw new Error("The first instance stopped after a second start.");

  const { browser, page } = await connectPage();
  await page.getByText("Assistant", { exact: false }).first().click();
  await page.screenshot({ path: join(OUT, "ready.png") });
  await captureDesktop("ready-desktop.png");
  const listed = agentsFrom(
    await page.evaluate(`(async () => {
      const api = window.openbot;
      return api && api.agent && api.agent.listAgents ? await api.agent.listAgents() : [];
    })()`),
  );
  report.agents = listed;
  if (listed.length !== 1) throw new Error("The window did not show one bot.");
  const mcpListed = await page.evaluate(`(async () => {
    const api = window.openbot;
    return api && api.agent && api.agent.listMcpServers ? await api.agent.listMcpServers() : [];
  })()`);
  writeFileSync(join(OUT, "mcp-servers.json"), `${JSON.stringify(mcpListed, null, 2)}\n`);
  const agent = listed[0];
  if (!agent) throw new Error("The first bot is missing.");

  await page.evaluate(
    `(async () => {
      const api = window.openbot;
      if (!api || !api.agent || !api.agent.sendMessage) throw new Error("sendMessage is missing.");
      return api.agent.sendMessage({ agentId: ${JSON.stringify(agent.id)}, text: "USE_HARNESS please call the harness echo tool." });
    })()`,
  );

  await waitFor("the harness tool call", 90_000, () => mcp.calls.length > 0, first.log);
  await waitFor(
    "the proxy request",
    90_000,
    () => proxy.requests.some((request) => request.path === "/anthropic/v1/messages"),
    first.log,
  );
  await waitFor("idle after the turn", 60_000, () => readStatus(paths.statusFile)?.idle === true, first.log);
  const workingMemory = await sampleElectronMemory(paths.userData);
  report.workingMemory = workingMemory;
  await page.getByText("Assistant", { exact: false }).first().click();
  await page.screenshot({ path: join(OUT, "working.png") });
  await captureDesktop("working-desktop.png");
  await browser.close();

  await stopChild(first.child);
  assertStopped();
  await waitFor("idle stop", 30_000, () => first.child.exitCode !== null || first.child.killed);
  const stoppedReady = spawn("bun", ["scripts/devspace/status.ts", "--ready"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      OPENBOT_DEVSPACE_DATA: paths.dataRoot,
      OPENBOT_DEVSPACE_STATUS_FILE: paths.statusFile,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stoppedReadyCode = await new Promise<number>((resolve) => {
    stoppedReady.on("exit", (code) => resolve(code ?? 1));
  });
  if (stoppedReadyCode === 0) throw new Error("status --ready succeeded after stop.");

  rmSync(paths.statusFile, { force: true });
  const second = await launch(paths, extra);
  await waitFor("ready after restart", 120_000, () => readStatus(paths.statusFile)?.ready === true, second.log);
  const restarted = readStatus(paths.statusFile);
  if (restarted) report.restartStatus = restarted;
  if (restarted?.agentCount !== 1) throw new Error("Restart created a second bot.");
  const again = await connectPage();
  const listedAgain = agentsFrom(
    await again.page.evaluate(`(async () => {
      const api = window.openbot;
      return api && api.agent && api.agent.listAgents ? await api.agent.listAgents() : [];
    })()`),
  );
  report.agentsAfterRestart = listedAgain;
  if (!Array.isArray(listedAgain) || listedAgain.length !== 1 || listedAgain[0]?.id !== agent.id)
    throw new Error("Restart did not keep the same bot.");
  await again.page.getByText("Assistant", { exact: false }).first().click();
  await again.page.screenshot({ path: join(OUT, "restart.png") });
  await captureDesktop("restart-desktop.png");
  await again.browser.close();
  await stopChild(second.child);
  assertStopped();
  const stoppedAgain = spawn("bun", ["scripts/devspace/status.ts", "--ready"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      OPENBOT_DEVSPACE_DATA: paths.dataRoot,
      OPENBOT_DEVSPACE_STATUS_FILE: paths.statusFile,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stoppedAgainCode = await new Promise<number>((resolve) => {
    stoppedAgain.on("exit", (code) => resolve(code ?? 1));
  });
  if (stoppedAgainCode === 0) throw new Error("status --ready succeeded after the second stop.");

  const exhausted = await startStandInProxy({ token: TOKEN, exhausted: true });
  const exhaustedResponse = await fetch(`${exhausted.baseUrl}/anthropic/v1/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: "{}",
  });
  report.allowanceStatus = exhaustedResponse.status;
  if (exhaustedResponse.status !== 429) throw new Error("The stand-in proxy did not return 429.");
  await exhausted.close();

  const unauthorized = await fetch(`${proxy.baseUrl}/codex/v1/responses`, {
    method: "POST",
    headers: { Authorization: "Bearer wrong", "content-type": "application/json" },
    body: "{}",
  });
  report.codexUnauthorized = unauthorized.status;
  const codex = await fetch(`${proxy.baseUrl}/codex/v1/responses`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: "{}",
  });
  report.codexStatus = codex.status;
  if (codex.status !== 200) throw new Error("The Codex stand-in path failed.");

  report.mcpCalls = mcp.calls.map((call) => ({ name: call.name }));
  report.proxyPaths = proxy.requests.map((request) => request.path);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  report.mcpCalls = mcp.calls.map((call) => ({ name: call.name }));
  report.proxyPaths = proxy.requests.map((request) => request.path);
  writeFileSync(join(OUT, "proxy-requests.json"), `${JSON.stringify(proxy.requests, null, 2)}\n`);
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const child of launched) await stopChild(child);
  await proxy.close();
  await mcp.close();
  if (process.env.OPENBOT_DEVSPACE_KEEP_DATA !== "1") await rm(root, { recursive: true, force: true });
}

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
