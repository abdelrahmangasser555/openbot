import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { readJsonText } from "../../src/main/devspace/json";

const projectRoot = resolve(import.meta.dirname, "../..");
const OUT = resolve(projectRoot, ".openbot-build/devspace-launcher-ui-e2e");
const SHOTS = resolve(projectRoot, "docs/devspace/screenshots");
const TICKET = "dsh_uiticket_abcdefghijklmnopqrstuvwx";

mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function listenMock(): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "POST" && url.pathname === "/internal/launcher/handoff/consume") {
      const header = request.headers.authorization ?? "";
      if (header === `Bearer ${TICKET}`) {
        json(response, 200, {
          userId: "usr_alice",
          appId: "openbot",
          sessionId: "lns_ui",
          origin: "http://127.0.0.1:3198",
          env: {
            DEVSPACE_WORKSPACE_ROOT: "/workspaces",
            DEVSPACE_SKILLS_DIR: "/workspaces/.devspace/skills",
            DEVSPACE_BRAIN_DIR: "/workspaces/.devspace/brain",
            DEVSPACE_USER_NAME: "alice",
          },
        });
        return;
      }
      json(response, 401, { error: "Handoff ticket expired.", code: "handoff_expired" });
      return;
    }
    json(response, 404, { error: "not found" });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock API did not bind");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function rssMb(pid: number): number {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    return match ? Number(match[1]) / 1024 : 0;
  } catch {
    return 0;
  }
}

function treeSample(rootPid: number): { rssMb: number; commands: string[] } {
  try {
    const stdout = execFileSync("ps", ["-eo", "pid,ppid,rss,cmd"], { encoding: "utf8" });
    const rows = stdout
      .split("\n")
      .slice(1)
      .flatMap((line) => {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 4) return [];
        const pid = Number(parts[0]);
        const ppid = Number(parts[1]);
        const rss = Number(parts[2]);
        const cmd = parts.slice(3).join(" ");
        if (!Number.isFinite(pid) || !Number.isFinite(rss)) return [];
        return [{ pid, ppid, rss, cmd }];
      });
    const owned = new Set([rootPid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const row of rows) {
        if (owned.has(row.pid) || !owned.has(row.ppid)) continue;
        owned.add(row.pid);
        grew = true;
      }
    }
    const ownedRows = rows.filter((row) => owned.has(row.pid));
    return {
      rssMb: ownedRows.reduce((sum, row) => sum + row.rss, 0) / 1024,
      commands: ownedRows.map((row) => row.cmd),
    };
  } catch {
    return { rssMb: rssMb(rootPid), commands: [] };
  }
}

function isElectronCommand(command: string): boolean {
  return /electron(?:-vite)?(?:\s|$|\/)/i.test(command) || command.includes("Electron");
}

async function waitHealth(origin: string, limitMs: number): Promise<number> {
  const started = Date.now();
  const deadline = started + limitMs;
  for (;;) {
    try {
      const response = await fetch(`${origin}/health`);
      if (response.status === 200) return Date.now() - started;
    } catch {}
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${origin}/health.`);
    await delay(50);
  }
}

function spawnLogged(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): { child: ReturnType<typeof spawn>; log: () => string } {
  const child = spawn(command, args, {
    cwd: projectRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    log = `${log}${chunk.toString("utf8")}`.slice(-12_000);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    log = `${log}${chunk.toString("utf8")}`.slice(-12_000);
  });
  return { child, log: () => log };
}

async function chrome() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((path): path is string => Boolean(path));
  for (const executablePath of candidates) {
    try {
      return await chromium.launch({ executablePath, headless: true });
    } catch {}
  }
  try {
    return await chromium.launch({ channel: "chrome", headless: true });
  } catch {
    return await chromium.launch({ channel: "chromium", headless: true });
  }
}

const workspace = await mkdtemp(join(tmpdir(), "openbot-devspace-ui-"));
mkdirSync(join(workspace, ".devspace", "brain", "digests"), { recursive: true });
mkdirSync(join(workspace, ".devspace", "skills", "note"), { recursive: true });
writeFileSync(
  join(workspace, ".devspace", "brain", "digests", "2026-12-31.md"),
  "# 31 December\nShipped the native window.\n",
);
writeFileSync(
  join(workspace, ".devspace", "skills", "note", "SKILL.md"),
  "---\nname: note\ndescription: Notes.\n---\n",
);
const tokenFile = join(workspace, "handoff-token");
writeFileSync(tokenFile, `${TICKET}\n`, { mode: 0o600 });
chmodSync(tokenFile, 0o600);

const api = await listenMock();
const httpPort = "18765";
const serveEnv: NodeJS.ProcessEnv = {
  ...process.env,
  OPENBOT_DEVSPACE: "1",
  DEVSPACE_LAUNCHER: "1",
  DEVSPACE_APP_ID: "openbot",
  DEVSPACE_TOKEN_FILE: tokenFile,
  DEVSPACE_TOKEN: "",
  DEVSPACE_AI_PROXY_URL: "http://127.0.0.1:8080",
  DEVSPACE_API_URL: api.origin,
  DEVSPACE_WORKSPACES_DIR: workspace,
  DEVSPACE_SKILLS_DIR: "/workspaces/.devspace/skills",
  DEVSPACE_BRAIN_DIR: "/workspaces/.devspace/brain",
  DEVSPACE_WORKSPACE_ROOT: "/workspaces",
  DEVSPACE_USER_NAME: "alice",
  DEVSPACE_FRAME_ANCESTORS: "http://127.0.0.1:1421",
  PORT: httpPort,
  HOST: "127.0.0.1",
  HOME: process.env.HOME ?? homedir(),
};

const report: {
  passed: boolean;
  error: string;
  http: { origin: string; coldStartMs: number; idleRssMb: number; pid: number | null };
  app: {
    origin: string;
    coldStartMs: number;
    idleRssMb: number;
    pid: number | null;
    readyLine: string;
    electronCommands: string[];
    agentCount: number;
  };
  screenshots: string[];
} = {
  passed: false,
  error: "",
  http: { origin: "", coldStartMs: 0, idleRssMb: 0, pid: null },
  app: {
    origin: "",
    coldStartMs: 0,
    idleRssMb: 0,
    pid: null,
    readyLine: "",
    electronCommands: [],
    agentCount: 0,
  },
  screenshots: [],
};

const children: ReturnType<typeof spawn>[] = [];

try {
  const httpStarted = Date.now();
  const serve = spawnLogged("bun", ["scripts/devspace/serve.ts"], serveEnv);
  children.push(serve.child);
  const origin = `http://127.0.0.1:${httpPort}`;
  report.http.origin = origin;
  report.http.coldStartMs = await waitHealth(origin, 15_000);
  report.http.pid = serve.child.pid ?? null;
  await delay(400);
  report.http.idleRssMb = serve.child.pid ? rssMb(serve.child.pid) : 0;
  writeFileSync(join(OUT, "serve.log"), `${serve.log()}\n`);
  writeFileSync(
    join(OUT, "http-timing.json"),
    `${JSON.stringify({ spawnToHealthMs: Date.now() - httpStarted, ...report.http }, null, 2)}\n`,
  );

  const browser = await chrome();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("text=Do not put a token in the address");
  await page.screenshot({ path: join(SHOTS, "native-window-splash.png"), fullPage: true });
  report.screenshots.push("docs/devspace/screenshots/native-window-splash.png");
  const boot = await page.request.post(`${origin}/devspace/bootstrap`, {
    headers: { origin, "content-type": "application/json" },
    data: { code: TICKET },
    maxRedirects: 0,
  });
  if (boot.status() !== 303) throw new Error(`Bootstrap returned ${boot.status()} instead of 303.`);
  const cookie = boot.headers()["set-cookie"] ?? "";
  if (!/HttpOnly/i.test(cookie) || !/SameSite=Strict/i.test(cookie))
    throw new Error("Bootstrap cookie is missing HttpOnly SameSite=Strict.");
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("text=Morning briefing");
  const body = await page.locator("body").innerText();
  if (!body.includes("[alice]/")) throw new Error("Morning briefing folder label is missing.");
  if (!body.includes("Shipped the native window.")) throw new Error("Morning briefing digest is missing.");
  if (!body.includes("Chat: brain-today")) throw new Error("Chat: brain-today is missing.");
  if (!body.includes("Assistant")) throw new Error("Assistant chat is missing.");
  if (body.includes(TICKET) || page.url().includes("dsh_")) throw new Error("A hand-off ticket leaked into the UI.");
  await page.screenshot({ path: join(SHOTS, "native-window-briefing.png"), fullPage: true });
  report.screenshots.push("docs/devspace/screenshots/native-window-briefing.png");
  await browser.close();
  serve.child.kill("SIGTERM");

  const dataRoot = await mkdtemp(join(tmpdir(), "openbot-devspace-app-"));
  const appPort = "18766";
  const appEnv: NodeJS.ProcessEnv = {
    ...process.env,
    OPENBOT_DEVSPACE: "1",
    OPENBOT_DEVSPACE_DATA: dataRoot,
    DEVSPACE_EXECUTION_MODE: "local",
    DEVSPACE_LAUNCHER: "1",
    DEVSPACE_APP_ID: "openbot",
    DEVSPACE_FOREGROUND: "1",
    DEVSPACE_WORKSPACES_DIR: workspace,
    DEVSPACE_SKILLS_DIR: "/workspaces/.devspace/skills",
    DEVSPACE_BRAIN_DIR: "/workspaces/.devspace/brain",
    DEVSPACE_USER_NAME: "alice",
    DEVSPACE_G3CODE_ENABLED: "0",
    PORT: appPort,
    HOST: "127.0.0.1",
  };
  const appStarted = Date.now();
  const app = spawnLogged("bun", ["run", "devspace:start"], appEnv);
  children.push(app.child);
  const appOrigin = `http://127.0.0.1:${appPort}`;
  report.app.origin = appOrigin;
  try {
    report.app.coldStartMs = await waitHealth(appOrigin, 15_000);
  } catch (error) {
    writeFileSync(join(OUT, "start.log"), `${app.log()}\n`);
    throw new Error(`${error instanceof Error ? error.message : String(error)} log=${app.log()}`);
  }
  await delay(500);
  report.app.pid = app.child.pid ?? null;
  const sample = app.child.pid ? treeSample(app.child.pid) : { rssMb: 0, commands: [] };
  report.app.idleRssMb = sample.rssMb;
  report.app.electronCommands = sample.commands.filter(isElectronCommand);
  report.app.readyLine =
    app
      .log()
      .split("\n")
      .find((line) => line.includes("devsist ready")) ?? "";
  const statusPath = join(dataRoot, ".config", "OpenBot", "devspace-status-v1.json");
  try {
    const status = readJsonText(readFileSync(statusPath, "utf8"));
    report.app.agentCount = typeof status?.agentCount === "number" ? status.agentCount : 0;
  } catch {
    report.app.agentCount = 0;
  }
  writeFileSync(join(OUT, "start.log"), `${app.log()}\n`);
  writeFileSync(
    join(OUT, "app-timing.json"),
    `${JSON.stringify({ spawnToHealthMs: Date.now() - appStarted, ...report.app }, null, 2)}\n`,
  );
  if (!report.app.readyLine.includes("runtime=bun")) throw new Error("devspace:start did not report runtime=bun.");
  if (report.app.electronCommands.length > 0)
    throw new Error(`devspace:start still has Electron: ${report.app.electronCommands.join(" | ")}`);
  if (report.app.coldStartMs >= 3_000) throw new Error(`Cold start ${report.app.coldStartMs} ms is not under 3 s.`);
  if (report.app.idleRssMb >= 300)
    throw new Error(`Idle RSS ${report.app.idleRssMb.toFixed(1)} MB is not under 300 MB.`);
  if (report.app.agentCount < 1) throw new Error("Headless agent count is 0.");
  app.child.kill("SIGTERM");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
  await api.close();
  await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
}

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (!report.passed) process.exit(1);
