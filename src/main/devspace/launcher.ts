import { lstat, mkdir, symlink } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { registerSecretValue } from "@openbot/logging";
import {
  BOOTSTRAP_PATH,
  codeFromBootstrapBody,
  DevSpaceBootstrapError,
  DevSpaceBootstrapStore,
  hostOrigin,
  openFromBootstrapBody,
  originAllowed,
  parseSessionCookie,
  requestOrigin,
  sessionCookieHeader,
} from "./bootstrap";
import { brainTodayChatId, type DevSpaceBriefing, isBrainTodayChat, loadMorningBriefing } from "./briefing";
import { type DevSpaceConfig, isHttpUrl, readDevSpaceConfig } from "./config";
import { confineDevSpacePath, hostWorkspaceRoot, mapVirtualToHost, virtualWorkspaceRoot } from "./confine";
import {
  consumeHandoffTicket,
  DevSpaceHandoffError,
  type DevSpaceHandoffSession,
  readProcessHandoffTicket,
  ticketFromRequest,
} from "./handoff";
import { readJsonText } from "./json";
import { isDevSpaceHandoffTicket, redactDevSpaceSecrets } from "./redact";
import { listDevSpaceSkills } from "./skills-dir";

const DEFAULT_PORT = 3198;
const DEFAULT_HOST = "127.0.0.1";
const MAX_BODY = 16_384;
const DEFAULT_ANCESTORS = [
  "http://127.0.0.1:1421",
  "http://localhost:1421",
  "http://127.0.0.1:1420",
  "http://localhost:1420",
];

export interface DevSpaceOpenRequest {
  kind: "chat";
  chatId: string;
}

export interface DevSpaceLauncher {
  origin: string;
  port: number;
  host: string;
  close: () => Promise<void>;
  ready: () => boolean;
  session: () => DevSpaceHandoffSession | null;
  lastOpen: () => DevSpaceOpenRequest | null;
  briefing: () => DevSpaceBriefing | null;
  logs: () => string[];
}

export interface DevSpaceLauncherOptions {
  environment?: NodeJS.ProcessEnv;
  config?: DevSpaceConfig | null;
  consume?: (ticket: string) => Promise<DevSpaceHandoffSession>;
  log?: (line: string) => void;
  now?: () => number;
}

let running: DevSpaceLauncher | null = null;

export function frameAncestors(environment: NodeJS.ProcessEnv = process.env): string[] {
  const fromList = (environment.DEVSPACE_FRAME_ANCESTORS?.trim() ?? "")
    .split(/\s+/u)
    .filter((origin) => origin && isHttpUrl(origin));
  if (fromList.length > 0) return [...new Set(fromList)];
  const extras = [environment.DEVELOPER_ORIGIN, environment.ADMIN_ORIGIN].flatMap((value) => {
    const origin = value?.trim();
    return origin && isHttpUrl(origin) ? [origin] : [];
  });
  return [...new Set([...DEFAULT_ANCESTORS, ...extras])];
}

export function launcherPort(environment: NodeJS.ProcessEnv = process.env): number | null {
  if (environment.DEVSPACE_HTTP_PARENT === "1") return null;
  const launched =
    environment.DEVSPACE_APP_ID === "openbot" ||
    Boolean(environment.DEVSPACE_LAUNCHER_ORIGIN?.trim()) ||
    Boolean(environment.DEVSPACE_TOKEN_FILE?.trim()) ||
    environment.DEVSPACE_LAUNCHER === "1";
  if (!launched) return null;
  const raw = environment.PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 0 && port <= 65_535 ? port : null;
}

function contentSecurityPolicy(environment: NodeJS.ProcessEnv): string {
  return `default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self' ${frameAncestors(environment).join(" ")}`;
}

function send(response: ServerResponse, status: number, body: unknown, environment: NodeJS.ProcessEnv): void {
  if (response.headersSent) return;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": contentSecurityPolicy(environment),
  });
  response.end(typeof body === "string" ? body : JSON.stringify(body));
}

function sendHtml(
  response: ServerResponse,
  html: string,
  environment: NodeJS.ProcessEnv,
  cookie?: string,
  status = 200,
): void {
  const headers: { [name: string]: string } = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": contentSecurityPolicy(environment),
  };
  if (cookie) headers["set-cookie"] = cookie;
  response.writeHead(status, headers);
  response.end(html);
}

function sendRedirect(
  response: ServerResponse,
  location: string,
  environment: NodeJS.ProcessEnv,
  cookie?: string,
): void {
  const headers: { [name: string]: string } = {
    location,
    "cache-control": "no-store",
    "content-security-policy": contentSecurityPolicy(environment),
  };
  if (cookie) headers["set-cookie"] = cookie;
  response.writeHead(303, headers);
  response.end();
}

function urlOf(request: IncomingMessage, origin: string): URL {
  return new URL(request.url ?? "/", origin);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY) throw new Error("Request body is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseOpen(value: unknown): DevSpaceOpenRequest | null {
  if (!isDynamicRecord(value) || value.kind !== "chat" || !isString(value.chatId) || !value.chatId.trim()) return null;
  return { kind: "chat", chatId: value.chatId.trim() };
}

function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
}

function chatsOf(lastOpen: DevSpaceOpenRequest | null): { id: string; title: string }[] {
  const chats = [
    { id: brainTodayChatId(), title: "Chat: brain-today" },
    { id: "assistant", title: "Assistant" },
  ];
  if (lastOpen && !chats.some((chat) => chat.id === lastOpen.chatId)) {
    chats.push({ id: lastOpen.chatId, title: `Chat: ${lastOpen.chatId}` });
  }
  return chats;
}

function appHtml(input: {
  briefing: DevSpaceBriefing | null;
  lastOpen: DevSpaceOpenRequest | null;
  ready: boolean;
  userName: string;
  needsBootstrap: boolean;
}): string {
  if (input.needsBootstrap) {
    return `<!doctype html>
<html lang="en-GB">
<meta charset="utf-8">
<title>Devsist — DevSpace</title>
<body>
<main>
  <h1>Devsist</h1>
  <p>Open this window from Dev Box. Do not put a token in the address.</p>
</main>
</body>
</html>`;
  }
  const userName = input.userName.trim() || "user";
  const chats = chatsOf(input.lastOpen);
  const activeId = input.lastOpen?.chatId || brainTodayChatId();
  const briefing = input.briefing;
  const card = briefing
    ? `<article class="briefing"><h2>Morning briefing</h2><p><a href="/workspaces/.devspace/brain">${escapeHtml(briefing.folderLabel)}</a></p><pre>${escapeHtml(briefing.markdown)}</pre></article>`
    : `<article class="briefing"><h2>Morning briefing</h2><p>No digest yet for ${escapeHtml(userName)}.</p></article>`;
  const chatItems = chats
    .map(
      (chat) =>
        `<li${chat.id === activeId ? ' aria-current="page"' : ""}><a href="/?chat=${encodeURIComponent(chat.id)}">${escapeHtml(chat.title)}</a></li>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en-GB">
<meta charset="utf-8">
<title>Devsist — DevSpace</title>
<style>
  html, body { margin: 0; height: 100%; font-family: ui-sans-serif, system-ui, sans-serif; background: #111; color: #f4f4f5; }
  body { display: grid; grid-template-columns: 16rem 1fr; }
  aside { background: #1c1c1f; padding: 1rem; border-right: 1px solid #2a2a2e; overflow-wrap: anywhere; }
  main { padding: 1.5rem; overflow: auto; }
  h1, h2 { font-weight: 600; }
  a { color: #e4e4e7; }
  pre { white-space: pre-wrap; }
  .briefing { background: #18181b; padding: 1rem; border-radius: 0.75rem; }
  ul { list-style: none; padding: 0; }
  li[aria-current="page"] a { font-weight: 700; }
</style>
<body>
<aside>
  <h1>Devsist</h1>
  <p>${escapeHtml(userName)}</p>
  <p>${input.ready ? "ready" : "starting"}</p>
  <h2>Chats</h2>
  <ul>${chatItems}</ul>
</aside>
<main>
  ${card}
  <p id="open">${escapeHtml(input.lastOpen ? `Chat: ${input.lastOpen.chatId}` : "Chat: brain-today")}</p>
</main>
</body>
</html>`;
}

function skillsDirOf(config: DevSpaceConfig, environment: NodeJS.ProcessEnv): string {
  return (
    environment.DEVSPACE_SKILLS_DIR?.trim() ||
    config.skillsDir ||
    join(virtualWorkspaceRoot(environment), ".devspace", "skills")
  );
}

function brainDirOf(config: DevSpaceConfig, environment: NodeJS.ProcessEnv): string {
  return (
    environment.DEVSPACE_BRAIN_DIR?.trim() ||
    config.brainDir ||
    join(virtualWorkspaceRoot(environment), ".devspace", "brain")
  );
}

export async function ensureSkillAdapters(input: {
  agentWorkspace: string;
  skillsDir: string;
  brainDir: string;
  hostRoot: string;
  environment?: NodeJS.ProcessEnv;
}): Promise<void> {
  const environment = input.environment ?? process.env;
  await mkdir(mapVirtualToHost(input.hostRoot, input.skillsDir, environment), { recursive: true });
  await mkdir(mapVirtualToHost(input.hostRoot, input.brainDir, environment), { recursive: true });
  const skills = await confineDevSpacePath(input.hostRoot, input.skillsDir, environment);
  const brain = await confineDevSpacePath(input.hostRoot, input.brainDir, environment);
  const links = [
    { path: join(input.agentWorkspace, ".agents", "skills"), target: skills },
    { path: join(input.agentWorkspace, ".claude", "skills"), target: skills },
    { path: join(input.agentWorkspace, ".agents", "brain"), target: brain },
  ];
  for (const link of links) {
    try {
      await lstat(link.path);
    } catch {
      await mkdir(dirname(link.path), { recursive: true });
      await symlink(link.target, link.path);
    }
  }
}

async function listen(server: Server, host: string, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Devsist launcher did not bind a port.");
  return address.port;
}

export async function startDevSpaceLauncher(options: DevSpaceLauncherOptions = {}): Promise<DevSpaceLauncher | null> {
  const environment = options.environment ?? process.env;
  const config = options.config === undefined ? readDevSpaceConfig(environment) : options.config;
  if (!config) return null;
  const port = launcherPort(environment);
  if (port === null) return null;
  if (running) return running;
  const host = environment.HOST?.trim() || DEFAULT_HOST;
  const logs: string[] = [];
  const writeLog = (line: string) => {
    const redacted = redactDevSpaceSecrets(line.replace(/\n+$/u, ""));
    if (!redacted) return;
    logs.push(redacted);
    options.log?.(redacted);
  };
  const token = environment.DEVSPACE_TOKEN?.trim() ?? "";
  if (token) registerSecretValue(token);
  let session: DevSpaceHandoffSession | null = null;
  let acceptedTicket = "";
  let lastOpen: DevSpaceOpenRequest | null = null;
  let briefing: DevSpaceBriefing | null = null;
  let serving = false;
  const bootstrap = new DevSpaceBootstrapStore(options.now);
  const hostRoot = hostWorkspaceRoot(config.workspacesDir || virtualWorkspaceRoot(environment), environment);

  const consume = async (ticket: string, launcherOrigin: string): Promise<DevSpaceHandoffSession | null> => {
    if (ticket && ticket === acceptedTicket) return session;
    const next = options.consume ? await options.consume(ticket) : await consumeHandoffTicket(ticket, environment);
    session = next;
    acceptedTicket = ticket;
    for (const [name, value] of Object.entries(next.env)) {
      if (/token|secret|password|authorization/iu.test(name) || isDevSpaceHandoffTicket(value))
        registerSecretValue(value);
      if (!environment[name]) environment[name] = value;
    }
    registerSecretValue(ticket);
    bootstrap.register(ticket, launcherOrigin, next);
    return next;
  };

  let boundPort = port;
  const server = createServer((request, response) => {
    void (async () => {
      const origin = `http://${host}:${boundPort}`;
      const url = urlOf(request, origin);
      if (url.searchParams.has("token") || url.searchParams.has("ticket") || url.searchParams.has("code")) {
        send(response, 400, { error: "token must not appear in the URL" }, environment);
        return;
      }
      const headerTicket = ticketFromRequest(request);
      if (headerTicket) {
        try {
          await consume(headerTicket, origin);
        } catch (error) {
          if (error instanceof DevSpaceHandoffError) {
            send(
              response,
              error.status,
              { error: redactDevSpaceSecrets(error.message), code: error.code },
              environment,
            );
            return;
          }
          throw error;
        }
      }
      if (request.method === "GET" && url.pathname === "/health") {
        if (!serving) {
          send(response, 503, { ok: false, ready: false, error: "unready", code: "unready" }, environment);
          return;
        }
        send(response, 200, { ok: true, ready: true, appId: "openbot" }, environment);
        return;
      }
      if (request.method === "GET" && url.pathname === "/open") {
        send(response, 200, { open: lastOpen }, environment);
        return;
      }
      if (request.method === "POST" && url.pathname === "/open") {
        if (!serving) {
          send(response, 503, { error: "unready", code: "unready" }, environment);
          return;
        }
        const raw = await readBody(request);
        const parsed = raw ? readJsonText(raw) : {};
        if (raw && parsed === null) {
          send(response, 400, { error: "invalid_path", code: "invalid_path" }, environment);
          return;
        }
        const open = parseOpen(parsed);
        if (!open) {
          send(response, 400, { error: "chatId is required.", code: "invalid_path" }, environment);
          return;
        }
        lastOpen = isBrainTodayChat(open.chatId) ? { kind: "chat", chatId: brainTodayChatId() } : open;
        send(response, 200, { accepted: true, open: lastOpen }, environment);
        return;
      }
      if (request.method === "GET" && url.pathname === BOOTSTRAP_PATH) {
        send(
          response,
          405,
          { error: "Use POST /devspace/bootstrap with a code in the body.", code: "method_not_allowed" },
          environment,
        );
        return;
      }
      if (request.method === "POST" && url.pathname === BOOTSTRAP_PATH) {
        if (!serving) {
          send(response, 503, { error: "unready", code: "unready" }, environment);
          return;
        }
        const launcherOrigin = hostOrigin(request, origin);
        const originHeader = requestOrigin(request);
        if (!originAllowed(originHeader, launcherOrigin, frameAncestors(environment))) {
          send(response, 403, { error: "Bootstrap origin is not allowed.", code: "invalid_origin" }, environment);
          return;
        }
        const rawBody = await readBody(request);
        const code = codeFromBootstrapBody(rawBody) || ticketFromRequest(request);
        const bootOpen = openFromBootstrapBody(rawBody);
        try {
          let handoff: DevSpaceHandoffSession;
          try {
            handoff = bootstrap.consume(code, launcherOrigin);
          } catch (error) {
            if (
              !(error instanceof DevSpaceBootstrapError) ||
              error.code !== "handoff_expired" ||
              !isDevSpaceHandoffTicket(code)
            )
              throw error;
            const next = await consume(code, launcherOrigin);
            if (!next) throw error;
            handoff = bootstrap.consume(code, launcherOrigin);
          }
          if (bootOpen) {
            lastOpen = isBrainTodayChat(bootOpen.chatId) ? { kind: "chat", chatId: brainTodayChatId() } : bootOpen;
          }
          sendRedirect(response, "/", environment, sessionCookieHeader(bootstrap.putCookie(handoff)));
        } catch (error) {
          if (error instanceof DevSpaceBootstrapError || error instanceof DevSpaceHandoffError) {
            send(
              response,
              error.status,
              { error: redactDevSpaceSecrets(error.message), code: error.code },
              environment,
            );
            return;
          }
          throw error;
        }
        return;
      }
      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/embed")) {
        if (!serving) {
          send(response, 503, { error: "unready", code: "unready" }, environment);
          return;
        }
        const cookieHeader = Array.isArray(request.headers.cookie) ? request.headers.cookie[0] : request.headers.cookie;
        const cookieSession = bootstrap.sessionForCookie(parseSessionCookie(cookieHeader));
        let issuedCookie: string | undefined;
        if (!cookieSession && session && headerTicket) {
          issuedCookie = sessionCookieHeader(bootstrap.putCookie(session));
        }
        const userName = session?.userName || environment.DEVSPACE_USER_NAME?.trim() || config.userName || "user";
        const needsBootstrap = Boolean(session) && !cookieSession && !issuedCookie;
        sendHtml(
          response,
          appHtml({
            briefing,
            lastOpen,
            ready: serving,
            userName,
            needsBootstrap,
          }),
          environment,
          issuedCookie,
          needsBootstrap ? 401 : 200,
        );
        return;
      }
      send(response, 404, { error: "not found" }, environment);
    })().catch((error) => {
      writeLog(error instanceof Error ? error.message : "launcher request failed");
      send(response, 500, { error: "internal" }, environment);
    });
  });

  boundPort = await listen(server, host, port);
  const origin = `http://${host}:${boundPort}`;
  writeLog(`launcher listening origin=${origin} tokenFile=${environment.DEVSPACE_TOKEN_FILE ? "yes" : "no"}`);

  const launcher: DevSpaceLauncher = {
    origin,
    port: boundPort,
    host,
    ready: () => serving,
    session: () => session,
    lastOpen: () => lastOpen,
    briefing: () => briefing,
    logs: () => [...logs],
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (running === launcher) running = null;
          if (error) reject(error);
          else resolve();
        });
      }),
  };
  running = launcher;

  try {
    const ticket = await readProcessHandoffTicket(environment);
    if (ticket) session = await consume(ticket, origin);
    serving = true;
  } catch (error) {
    serving = false;
    writeLog(error instanceof Error ? error.message : "launcher start failed");
    return launcher;
  }
  const userName = session?.userName || environment.DEVSPACE_USER_NAME?.trim() || config.userName || "user";
  try {
    briefing = await loadMorningBriefing({
      hostRoot,
      brainDir: brainDirOf(config, environment),
      userName,
      apiUrl: config.apiUrl,
      environment,
    });
  } catch (error) {
    writeLog(error instanceof Error ? error.message : "morning briefing failed");
  }
  try {
    await listDevSpaceSkills(hostRoot, skillsDirOf(config, environment), environment);
  } catch (error) {
    writeLog(error instanceof Error ? error.message : "skills scan failed");
  }
  writeLog("launcher ready");
  return launcher;
}

export async function stopDevSpaceLauncher(): Promise<void> {
  const current = running;
  running = null;
  if (current) await current.close();
}

export function runningDevSpaceLauncher(): DevSpaceLauncher | null {
  return running;
}
