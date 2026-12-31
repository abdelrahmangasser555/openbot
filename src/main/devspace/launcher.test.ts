import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { gatewayMcpServer, readDevSpaceConfig } from "./config";
import { confineDevSpacePath, DevSpacePathError } from "./confine";
import { DevSpaceHandoffError } from "./handoff";
import { startDevSpaceLauncher, stopDevSpaceLauncher } from "./launcher";
import { redactDevSpaceSecrets } from "./redact";
import { listDevSpaceSkills } from "./skills-dir";

const TICKET = "dsh_testticket_abcdefghijklmnopqrstuv";
const LASTING = "devspace-stand-in-token";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await stopDevSpaceLauncher();
});

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "openbot-devspace-launcher-"));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function enabledEnv(root: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    OPENBOT_DEVSPACE: "1",
    DEVSPACE_TOKEN: LASTING,
    DEVSPACE_AI_PROXY_URL: "https://proxy.example",
    DEVSPACE_APP_ID: "openbot",
    DEVSPACE_WORKSPACES_DIR: root,
    DEVSPACE_SKILLS_DIR: "/workspaces/.devspace/skills",
    DEVSPACE_BRAIN_DIR: "/workspaces/.devspace/brain",
    DEVSPACE_WORKSPACE_ROOT: "/workspaces",
    PORT: "0",
    HOST: "127.0.0.1",
    ...extra,
  };
}

async function listenMock(
  handle: (request: IncomingMessage, response: ServerResponse, url: URL) => void,
): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    handle(request, response, url);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock API did not bind");
  const origin = `http://127.0.0.1:${address.port}`;
  const close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  cleanups.push(close);
  return { origin, close };
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function sessionBody() {
  return {
    userId: "usr_alice",
    appId: "openbot",
    sessionId: "lns_1",
    origin: "http://127.0.0.1:3198",
    env: {
      DEVSPACE_WORKSPACE_ROOT: "/workspaces",
      DEVSPACE_SKILLS_DIR: "/workspaces/.devspace/skills",
      DEVSPACE_BRAIN_DIR: "/workspaces/.devspace/brain",
      DEVSPACE_MCP_GATEWAY_URL: "http://127.0.0.1:3200/mcp",
      DEVSPACE_USER_NAME: "alice",
    },
  };
}

describe("DevSpace launcher hand-off", () => {
  it("consumes a valid ticket from the Authorization header and rejects query tokens", async () => {
    const root = directory();
    const seen: string[] = [];
    const consumePaths: string[] = [];
    const api = await listenMock((request, response, url) => {
      if (request.method === "POST" && url.pathname === "/internal/launcher/handoff/consume") {
        consumePaths.push(`${url.pathname}${url.search}`);
        if (url.searchParams.has("token") || url.searchParams.has("ticket")) {
          json(response, 400, { error: "ticket must not appear in the URL" });
          return;
        }
        const header = request.headers.authorization ?? "";
        seen.push(header);
        if (header === `Bearer ${TICKET}`) {
          json(response, 200, sessionBody());
          return;
        }
        json(response, 401, { error: "Handoff ticket expired.", code: "handoff_expired" });
        return;
      }
      json(response, 404, { error: "not found" });
    });
    const logs: string[] = [];
    const env = enabledEnv(root, { DEVSPACE_API_URL: api.origin });
    const config = readDevSpaceConfig(env);
    const launcher = await startDevSpaceLauncher({ environment: env, config, log: (line) => logs.push(line) });
    if (!launcher) throw new Error("launcher did not start");
    const health = await fetch(`${launcher.origin}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, ready: true });
    const authed = await fetch(`${launcher.origin}/`, { headers: { authorization: `Bearer ${TICKET}` } });
    expect(authed.status).toBe(200);
    expect(launcher.session()?.userId).toBe("usr_alice");
    expect(seen).toEqual([`Bearer ${TICKET}`]);
    expect(consumePaths).toEqual(["/internal/launcher/handoff/consume"]);
    const query = await fetch(`${launcher.origin}/health?token=${TICKET}`);
    expect(query.status).toBe(400);
    const ticketQuery = await fetch(`${launcher.origin}/embed?ticket=${TICKET}`);
    expect(ticketQuery.status).toBe(400);
    expect(logs.join("\n")).not.toContain(TICKET);
    expect(logs.join("\n")).not.toMatch(/dsh_/);
  });

  it("rejects an expired ticket and a consumed ticket", async () => {
    const root = directory();
    let uses = 0;
    const api = await listenMock((request, response, url) => {
      if (request.method !== "POST" || url.pathname !== "/internal/launcher/handoff/consume") {
        json(response, 404, {});
        return;
      }
      const header = request.headers.authorization ?? "";
      if (header === "Bearer dsh_expiredticket_abcdefghijklmnop") {
        json(response, 401, { error: "Handoff ticket expired.", code: "handoff_expired" });
        return;
      }
      if (header === `Bearer ${TICKET}`) {
        uses += 1;
        if (uses === 1) json(response, 200, sessionBody());
        else json(response, 401, { error: "Handoff ticket already used.", code: "handoff_consumed" });
        return;
      }
      json(response, 401, { error: "Handoff ticket expired.", code: "handoff_expired" });
    });
    const env = enabledEnv(root, { DEVSPACE_API_URL: api.origin });
    const launcher = await startDevSpaceLauncher({ environment: env, config: readDevSpaceConfig(env) });
    if (!launcher) throw new Error("launcher did not start");
    const expired = await fetch(`${launcher.origin}/`, {
      headers: { authorization: "Bearer dsh_expiredticket_abcdefghijklmnop" },
    });
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ code: "handoff_expired" });
    const first = await fetch(`${launcher.origin}/`, { headers: { authorization: `Bearer ${TICKET}` } });
    expect(first.status).toBe(200);
    const second = await fetch(`${launcher.origin}/`, {
      headers: { authorization: "Bearer dsh_otherticket_abcdefghijklmnopqr" },
    });
    expect(second.status).toBe(401);
    await stopDevSpaceLauncher();
    const consumedEnv = enabledEnv(root, { DEVSPACE_API_URL: api.origin, DEVSPACE_TOKEN: TICKET });
    const again = await startDevSpaceLauncher({
      environment: consumedEnv,
      config: readDevSpaceConfig(consumedEnv),
    });
    if (!again) throw new Error("launcher did not restart");
    expect(again.ready()).toBe(false);
    expect((await fetch(`${again.origin}/health`)).status).toBe(503);
  });

  it("reads a 0600 token file and refuses a world-readable file", async () => {
    const root = directory();
    const safe = join(root, "token");
    writeFileSync(safe, `${TICKET}\n`, { mode: 0o600 });
    chmodSync(safe, 0o600);
    const openFile = join(root, "open-token");
    writeFileSync(openFile, `${TICKET}\n`, { mode: 0o644 });
    chmodSync(openFile, 0o644);
    const api = await listenMock((_request, response, url) => {
      if (url.pathname !== "/internal/launcher/handoff/consume") {
        json(response, 404, {});
        return;
      }
      json(response, 200, sessionBody());
    });
    const env = enabledEnv(root, {
      DEVSPACE_API_URL: api.origin,
      DEVSPACE_TOKEN_FILE: safe,
      DEVSPACE_TOKEN: LASTING,
    });
    env.DEVSPACE_TOKEN = "";
    const logs: string[] = [];
    const launcher = await startDevSpaceLauncher({
      environment: env,
      config: readDevSpaceConfig(env),
      log: (line) => logs.push(line),
    });
    if (!launcher) throw new Error("launcher did not start");
    expect(launcher.ready()).toBe(true);
    expect(launcher.session()?.userId).toBe("usr_alice");
    expect(logs.join("\n")).not.toContain(TICKET);
    await stopDevSpaceLauncher();
    const bad = enabledEnv(root, { DEVSPACE_API_URL: api.origin, DEVSPACE_TOKEN_FILE: openFile });
    delete bad.DEVSPACE_TOKEN;
    const failed = await startDevSpaceLauncher({ environment: bad, config: readDevSpaceConfig(bad) });
    if (!failed) throw new Error("launcher did not start");
    expect(failed.ready()).toBe(false);
    expect(failed.logs().join("\n")).toMatch(/0600/);
    expect(failed.logs().join("\n")).not.toContain(TICKET);
  });
});

describe("DevSpace launcher health, CSP, open, and briefing", () => {
  it("keeps health unready when consume fails, then serves CSP, briefing, and Chat: brain-today", async () => {
    const root = directory();
    mkdirSync(join(root, ".devspace", "brain", "digests"), { recursive: true });
    mkdirSync(join(root, ".devspace", "skills", "note"), { recursive: true });
    writeFileSync(
      join(root, ".devspace", "brain", "digests", "2026-12-31.md"),
      "# 31 December\nShipped the launcher.\n",
    );
    writeFileSync(join(root, ".devspace", "skills", "note", "SKILL.md"), "---\nname: note\ndescription: Notes.\n---\n");
    const env = enabledEnv(root, {
      DEVSPACE_TOKEN: "dsh_willfailticket_abcdefghijklmn",
      DEVSPACE_FRAME_ANCESTORS: "http://127.0.0.1:1421",
      DEVSPACE_USER_NAME: "alice",
    });
    const unready = await startDevSpaceLauncher({
      environment: env,
      config: readDevSpaceConfig(env),
      consume: async () => {
        throw new DevSpaceHandoffError("handoff_expired", "Handoff ticket expired.");
      },
    });
    if (!unready) throw new Error("launcher did not start");
    const blocked = await fetch(`${unready.origin}/health`);
    expect(blocked.status).toBe(503);
    expect(await blocked.json()).toMatchObject({ ok: false, ready: false });
    await stopDevSpaceLauncher();

    const readyEnv = enabledEnv(root, {
      DEVSPACE_FRAME_ANCESTORS: "http://127.0.0.1:1421",
      DEVSPACE_USER_NAME: "alice",
    });
    const launcher = await startDevSpaceLauncher({
      environment: readyEnv,
      config: readDevSpaceConfig(readyEnv),
    });
    if (!launcher) throw new Error("launcher did not start");
    const health = await fetch(`${launcher.origin}/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("content-security-policy")).toBe(
      "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self' http://127.0.0.1:1421",
    );
    expect(health.headers.get("content-security-policy")).not.toContain("https://evil.example");
    const page = await fetch(`${launcher.origin}/`);
    const html = await page.text();
    expect(html).toContain("[alice]/");
    expect(html).toContain("Shipped the launcher.");
    expect(html).toContain("/workspaces/.devspace/brain");
    const opened = await fetch(`${launcher.origin}/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "chat", chatId: "brain-today" }),
    });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({ accepted: true, open: { kind: "chat", chatId: "brain-today" } });
    const shown = await fetch(`${launcher.origin}/`);
    expect(await shown.text()).toContain("Chat: brain-today");
  });

  it("does nothing when DevSpace is off", async () => {
    expect(await startDevSpaceLauncher({ environment: { PORT: "0" }, config: null })).toBeNull();
    expect(readDevSpaceConfig({})).toBeNull();
  });
});

describe("DevSpace skills and brain path confinement", () => {
  it("follows skill symlinks inside /workspaces and refuses escape", async () => {
    const root = directory();
    const canonical = join(root, ".devspace", "store", "shared");
    mkdirSync(canonical, { recursive: true });
    writeFileSync(join(canonical, "SKILL.md"), "---\nname: shared\ndescription: Shared skill.\n---\nUse it.\n");
    mkdirSync(join(root, ".devspace", "skills"), { recursive: true });
    symlinkSync(canonical, join(root, ".devspace", "skills", "shared"));
    const escapeRoot = directory();
    writeFileSync(join(escapeRoot, "SKILL.md"), "---\nname: leak\ndescription: Leak.\n---\n");
    symlinkSync(escapeRoot, join(root, ".devspace", "skills", "leak"));
    const env = enabledEnv(root);
    const skills = await listDevSpaceSkills(root, "/workspaces/.devspace/skills", env);
    expect(skills.map((skill) => skill.slug)).toEqual(["shared"]);
    expect(skills[0]?.body).toContain("Shared skill.");
    await expect(confineDevSpacePath(root, join(root, ".devspace", "skills", "leak"), env)).rejects.toBeInstanceOf(
      DevSpacePathError,
    );
    await expect(confineDevSpacePath(root, "/workspaces/../etc/passwd", env)).rejects.toBeInstanceOf(DevSpacePathError);
  });
});

describe("DevSpace secret redaction", () => {
  it("removes handoff tickets from log lines", () => {
    expect(redactDevSpaceSecrets(`Authorization: Bearer ${TICKET}`)).not.toContain(TICKET);
    expect(redactDevSpaceSecrets(`ticket=${TICKET}`)).toBe("ticket=[redacted]");
    expect(redactDevSpaceSecrets("fixture ready")).toBe("fixture ready");
  });
});

describe("DevSpace MCP gateway alias", () => {
  it("accepts MCP_GATEWAY_URL and does not attach a dsh_ ticket to MCP", () => {
    const env = {
      OPENBOT_DEVSPACE: "1",
      DEVSPACE_EXECUTION_MODE: "remote",
      DEVSPACE_TOKEN: TICKET,
      DEVSPACE_AI_PROXY_URL: "https://proxy.example",
      MCP_GATEWAY_URL: "http://127.0.0.1:3200/mcp",
      DEVSPACE_WORKSPACES_DIR: directory(),
    };
    const config = readDevSpaceConfig(env);
    expect(config?.mcpGateway).toBe("http://127.0.0.1:3200/mcp");
    expect(config?.skillsDir).toBe("/workspaces/.devspace/skills");
    expect(config?.brainDir).toBe("/workspaces/.devspace/brain");
    expect(gatewayMcpServer(config?.mcpGateway ?? "", TICKET).headers).toEqual([]);
  });
});
