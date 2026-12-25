import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/provider-exit-session-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-provider-exit-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const logPath = join(root, "protocol.jsonl");
const fakeCodex = join(root, "codex");
const fakeDriver = join(root, "cua-driver");
const driverRoot = await mkdtemp("/tmp/openbot-cua-");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
process.env.OPENBOT_FAKE_CODEX_LOG = logPath;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { CuaDriverRuntime } = await import("../src/main/cua-driver-runtime");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.OPENBOT_FAKE_CODEX_LOG, JSON.stringify({ pid: process.pid, ...entry }) + "\\n");
log({ start: true });
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let turns = 0;
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + process.pid, turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      setTimeout(() => {
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 50);
      return;
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      log({ method: message.method ?? null, threadId: (message.params || {}).threadId ?? null });
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

const FAKE_DRIVER = `#!/usr/bin/env node
const net = require("node:net");
const socket = process.argv[process.argv.indexOf("--socket") + 1];
net.createServer((connection) => connection.on("data", () => {})).listen(socket);
process.stdin.resume();
`;

interface ProtocolLine {
  pid: number;
  start?: boolean;
  method?: string | null;
  threadId?: string | null;
}

interface Report {
  passed: boolean;
  firstThread?: string;
  killedPid?: number;
  sessionAfterExit?: { externalSessionId: string; state: string } | null;
  secondTurn?: { pid: number; resumed: string | null; started: boolean; turnThread: string | null };
  driverExitAtQuit?: { announcements: number; sessionState: string | null };
  driverExitWhileRunning?: { announcements: number; sessionState: string | null };
  driverBackAfterExit?: { announcements: number; status: string };
  profileChangeAvailability?: boolean[];
  error?: string;
}

const report: Report = { passed: false };
const TURN_METHOD = "turn/start";
const START_METHOD = "thread/start";
const RESUME_METHOD = "thread/resume";

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

function protocol(): ProtocolLine[] {
  try {
    return completeLines(readFileSync(logPath, "utf8"))
      .filter(Boolean)
      .map((line): ProtocolLine => JSON.parse(line));
  } catch {
    return [];
  }
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
await writeFile(fakeDriver, FAKE_DRIVER, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});

function driverRuntime(name: string) {
  const daemon: { child: ChildProcess | null } = { child: null };
  const quit = { started: false };
  const runtime = new CuaDriverRuntime({
    executable: fakeDriver,
    endpoint: { kind: "unix-socket", directory: join(driverRoot, name) },
    stateDirectory: join(driverRoot, `${name}-home`),
    supported: true,
    hostBundleId: "run.openbot.e2e",
    platform: "darwin",
    spawnProcess: (command, args, options) => {
      daemon.child = spawn(command, args, options);
      return daemon.child;
    },
    readPermissions: async () => [
      { id: "screen-recording", granted: true },
      { id: "accessibility", granted: true },
    ],
    quitting: () => quit.started,
  });
  const announced = { count: 0 };
  runtime.onMcpServerChanged(() => {
    announced.count += 1;
    const timing = runtime.mcpServerForProviders() ? "after-background-work" : "now";
    void runCauseEffect(agents.notifyComputerUseChanged(timing)).catch(() => {});
  });
  return { runtime, announced, daemon, quit };
}

async function killDaemon({ runtime, daemon }: ReturnType<typeof driverRuntime>): Promise<void> {
  let stopped = false;
  runtime.onStateChanged((state) => {
    if (state.status === "error") stopped = true;
  });
  daemon.child?.kill("SIGTERM");
  await waitFor("the runtime to see the daemon stop", () => stopped);
}

const idle = (agentId: string) =>
  !agents.listQueue(agentId).deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));

const atQuit = driverRuntime("driver-at-quit");
const whileRunning = driverRuntime("driver-while-running");

function sessionState(agentId: string, externalSessionId: string): string | null {
  const threadId = store.list().find((one) => one.id === agentId)?.threadId ?? "";
  return (
    store.database.listProviderSessions(threadId).find((one) => one.externalSessionId === externalSessionId)?.state ??
    null
  );
}

try {
  await runCauseEffect(agents.initialize());
  await runCauseEffect(atQuit.runtime.warmUp());
  if (!atQuit.runtime.mcpServerForProviders())
    throw new Error(`The fake driver did not become ready: ${JSON.stringify(atQuit.runtime.lastState)}`);
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Provider exit",
      description: "Checks the provider session after a provider process exit.",
      avatarSeed: "provider-exit",
      avatarHue: null,
      initialMessage: "First message.",
    }),
  );
  const firstThread = await waitFor("the first turn to end", () => {
    const session = store.activeProviderSession(agent.id)?.externalSessionId;
    const started = protocol().some((line) => line.method === TURN_METHOD && line.threadId === session);
    return session && started && idle(agent.id) ? session : null;
  });
  report.firstThread = firstThread;

  const killedPid = protocol().find((line) => line.start)?.pid ?? 0;
  report.killedPid = killedPid;
  process.kill(killedPid, "SIGTERM");
  const restarted = await waitFor("Codex to start again", () =>
    protocol().find((line) => line.start && line.pid !== killedPid),
  );
  await waitFor("the provider to be ready again", () => agents.getStatus().phase === "ready");
  const state = sessionState(agent.id, firstThread);
  report.sessionAfterExit = state ? { externalSessionId: firstThread, state } : null;

  await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Second message." }));
  const turn = await waitFor("the second turn to start", () =>
    protocol().find((line) => line.pid === restarted.pid && line.method === TURN_METHOD),
  );
  await waitFor("the second turn to end", () => idle(agent.id));
  const lines = protocol().filter((line) => line.pid === restarted.pid);
  report.secondTurn = {
    pid: restarted.pid,
    resumed: lines.find((line) => line.method === RESUME_METHOD)?.threadId ?? null,
    started: lines.some((line) => line.method === START_METHOD),
    turnThread: turn.threadId ?? null,
  };

  atQuit.quit.started = true;
  await killDaemon(atQuit);
  report.driverExitAtQuit = {
    announcements: atQuit.announced.count,
    sessionState: sessionState(agent.id, firstThread),
  };

  await runCauseEffect(whileRunning.runtime.warmUp());
  await killDaemon(whileRunning);
  const deactivated = await waitFor("the session to be deactivated", () => {
    const current = sessionState(agent.id, firstThread);
    return current !== "active" && current;
  });
  report.driverExitWhileRunning = { announcements: whileRunning.announced.count, sessionState: deactivated };

  await waitFor("the driver to be ready again", () => whileRunning.runtime.mcpServerForProviders());
  report.driverBackAfterExit = {
    announcements: whileRunning.announced.count,
    status: whileRunning.runtime.lastState.status,
  };

  const availability: boolean[] = [];
  report.profileChangeAvailability = availability;
  whileRunning.runtime.onMcpServerChanged(() => {
    availability.push(whileRunning.runtime.mcpServerForProviders() !== null);
  });
  await rename(fakeDriver, `${fakeDriver}.offline`);
  const failedRestart = await runCauseEffect(whileRunning.runtime.setBrowserProfileAccess(false));
  await rename(`${fakeDriver}.offline`, fakeDriver);
  const recovered = await runCauseEffect(whileRunning.runtime.state());
  const restartedDriver = await runCauseEffect(whileRunning.runtime.setBrowserProfileAccess(true));

  report.passed =
    report.sessionAfterExit?.state === "active" &&
    report.secondTurn.resumed === firstThread &&
    !report.secondTurn.started &&
    report.secondTurn.turnThread === firstThread &&
    report.driverExitAtQuit.announcements === 0 &&
    report.driverExitAtQuit.sessionState === "active" &&
    report.driverBackAfterExit.announcements === 2 &&
    report.driverBackAfterExit.status === "ready" &&
    failedRestart.status === "error" &&
    recovered.status === "ready" &&
    restartedDriver.status === "ready" &&
    availability.length === 3 &&
    availability[0] === false &&
    availability[1] === true &&
    availability[2] === true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await runCauseEffect(atQuit.runtime.stop()).catch(() => {});
  await runCauseEffect(whileRunning.runtime.stop()).catch(() => {});
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  await rm(driverRoot, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
