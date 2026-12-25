import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decodeDevSpaceMcpServer, readDevSpaceConfig, withDevSpaceToken } from "./config";
import { devSpaceEnabled } from "./enabled";
import {
  pidAlive,
  processBelongsToDataDir,
  runningDevSpacePid,
  statusOwnerIsLive,
  stopDevSpaceInstance,
} from "./instance";
import { mergeDevSpaceProviderEnvironment } from "./provider-environment";
import { startDevSpaceStatus, writeDevSpaceStatus } from "./status";

const TOKEN = "devspace-stand-in-token";

function enabledEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    OPENBOT_DEVSPACE: "1",
    OPENBOT_DEVSPACE_TOKEN: TOKEN,
    OPENBOT_DEVSPACE_PROXY_BASE: "https://proxy.example",
    ...extra,
  };
}

async function waitUntil(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(label);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("DevSpace overlay", () => {
  const children: ReturnType<typeof spawn>[] = [];
  let directory = "";

  afterEach(async () => {
    for (const child of children) {
      if (child.pid && pidAlive(child.pid)) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }
    children.length = 0;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("does nothing when the flag is off", () => {
    expect(devSpaceEnabled({})).toBe(false);
    expect(readDevSpaceConfig({})).toBeNull();
    expect(
      mergeDevSpaceProviderEnvironment("claude", { ANTHROPIC_API_KEY: "kept" }, { OPENBOT_DEVSPACE_TOKEN: TOKEN }),
    ).toEqual({ ANTHROPIC_API_KEY: "kept" });
  });

  it("rejects a proxy base or gateway that is not an http URL", () => {
    expect(() => readDevSpaceConfig(enabledEnv({ OPENBOT_DEVSPACE_PROXY_BASE: "proxy.example" }))).toThrow(
      "OPENBOT_DEVSPACE_PROXY_BASE must be an http:// or https:// URL.",
    );
    expect(() => readDevSpaceConfig(enabledEnv({ OPENBOT_DEVSPACE_PROXY_BASE: "" }))).toThrow(
      "OPENBOT_DEVSPACE_PROXY_BASE is missing.",
    );
    expect(() => readDevSpaceConfig(enabledEnv({ OPENBOT_DEVSPACE_MCP_GATEWAY: "ftp://mcp.example/mcp" }))).toThrow(
      "OPENBOT_DEVSPACE_MCP_GATEWAY must be an http:// or https:// URL.",
    );
    expect(readDevSpaceConfig(enabledEnv())?.proxyBase).toBe("https://proxy.example");
  });

  it("attaches the DevSpace token only to owned HTTP MCP servers", () => {
    const thirdParty = decodeDevSpaceMcpServer({
      name: "notes",
      transport: "http",
      url: "https://third.example/mcp",
    });
    const owned = decodeDevSpaceMcpServer({
      name: "harness",
      transport: "http",
      url: "https://mcp.example/mcp",
    });
    const marked = decodeDevSpaceMcpServer({
      name: "internal",
      transport: "http",
      url: "https://other.example/mcp",
      internal: true,
    });
    if (!thirdParty || !owned || !marked) throw new Error("The MCP fixtures did not decode.");
    expect(withDevSpaceToken(thirdParty, TOKEN, ["https://mcp.example"]).headers).toEqual([]);
    expect(withDevSpaceToken(owned, TOKEN, ["https://mcp.example"]).headers).toEqual([
      { key: "Authorization", value: `Bearer ${TOKEN}` },
    ]);
    expect(withDevSpaceToken(marked, TOKEN, []).headers).toEqual([{ key: "Authorization", value: `Bearer ${TOKEN}` }]);
  });

  it("writes status atomically and rejects a stale or dead owner", async () => {
    directory = await mkdtemp(join(tmpdir(), "openbot-devspace-status-"));
    const paths = {
      dataRoot: directory,
      userData: join(directory, ".config", "OpenBot"),
      pidFile: join(directory, "openbot.pid"),
    };
    const statusPath = join(paths.userData, "devspace-status-v1.json");
    const child = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)", "--", `--user-data-dir=${paths.userData}`],
      { detached: true, stdio: "ignore" },
    );
    children.push(child);
    if (!child.pid) throw new Error("The holder process did not start.");
    await waitUntil(() => processBelongsToDataDir(child.pid ?? 0, paths), "holder");
    writeDevSpaceStatus(statusPath, {
      ready: true,
      idle: true,
      inUse: false,
      running: true,
      pid: child.pid,
      agentCount: 1,
      nextRoutineDueAt: null,
      updatedAt: new Date().toISOString(),
    });
    const written = JSON.parse(await readFile(statusPath, "utf8"));
    expect(written.ready).toBe(true);
    expect(written.pid).toBe(child.pid);
    expect(
      statusOwnerIsLive(
        {
          ready: true,
          idle: true,
          inUse: false,
          running: true,
          pid: child.pid,
          agentCount: 1,
          nextRoutineDueAt: null,
          updatedAt: new Date().toISOString(),
        },
        paths,
      ),
    ).toBe(true);
    expect(
      statusOwnerIsLive(
        {
          ready: true,
          idle: true,
          inUse: false,
          running: true,
          pid: child.pid,
          agentCount: 1,
          nextRoutineDueAt: null,
          updatedAt: new Date(Date.now() - 60_000).toISOString(),
        },
        paths,
      ),
    ).toBe(false);
    const stop = startDevSpaceStatus({
      userDataPath: paths.userData,
      ready: () => true,
      inUse: () => false,
      agentCount: () => 1,
      nextRoutineDueAt: () => null,
      onError: (error) => {
        throw error;
      },
    });
    stop();
    const stopped = JSON.parse(await readFile(statusPath, "utf8"));
    expect(stopped.ready).toBe(false);
    expect(stopped.running).toBe(false);
    process.kill(child.pid, "SIGKILL");
    await waitUntil(() => !pidAlive(child.pid ?? 0), "holder stop");
    expect(
      statusOwnerIsLive(
        {
          ready: true,
          idle: true,
          inUse: false,
          running: true,
          pid: child.pid,
          agentCount: 1,
          nextRoutineDueAt: null,
          updatedAt: new Date().toISOString(),
        },
        paths,
      ),
    ).toBe(false);
  });

  it("refuses a second owner and stops only this data directory", async () => {
    directory = await mkdtemp(join(tmpdir(), "openbot-devspace-life-"));
    const paths = {
      dataRoot: directory,
      userData: join(directory, ".config", "OpenBot"),
      pidFile: join(directory, "openbot.pid"),
    };
    const otherRoot = await mkdtemp(join(tmpdir(), "openbot-devspace-other-"));
    const owner = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)", "--", `--user-data-dir=${paths.userData}`],
      { detached: true, stdio: "ignore" },
    );
    const stranger = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)", "--", `--user-data-dir=${join(otherRoot, ".config", "OpenBot")}`],
      { detached: true, stdio: "ignore" },
    );
    children.push(owner, stranger);
    if (!owner.pid || !stranger.pid) throw new Error("The holder processes did not start.");
    await waitUntil(() => processBelongsToDataDir(owner.pid ?? 0, paths), "owner");
    await writeFile(paths.pidFile, `${stranger.pid}\n`);
    expect(runningDevSpacePid(paths)).toBe(owner.pid);
    expect(processBelongsToDataDir(stranger.pid, paths)).toBe(false);
    const stopped = await stopDevSpaceInstance(paths);
    expect(stopped).toBe(true);
    await waitUntil(() => !pidAlive(owner.pid ?? 0), "owner stop");
    expect(pidAlive(stranger.pid)).toBe(true);
    await rm(otherRoot, { recursive: true, force: true });
  });
});
