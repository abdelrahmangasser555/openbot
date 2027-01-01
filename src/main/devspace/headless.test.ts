import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readDevSpaceConfig } from "./config";
import { startDevSpaceHeadless } from "./headless";
import { pidAlive, processBelongsToDataDir, runningDevSpacePid } from "./instance";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "openbot-devspace-headless-"));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

describe("DevSpace headless agent", () => {
  it("starts the Assistant, skills, MCP bridge, and status without Electron", async () => {
    const root = directory();
    const dataRoot = join(root, "data");
    const userData = join(dataRoot, ".config", "OpenBot");
    const workspaces = join(root, "workspaces");
    mkdirSync(join(workspaces, ".devspace", "skills", "note"), { recursive: true });
    mkdirSync(join(workspaces, ".devspace", "brain", "digests"), { recursive: true });
    writeFileSync(
      join(workspaces, ".devspace", "skills", "note", "SKILL.md"),
      "---\nname: note\ndescription: Notes.\n---\n",
    );
    writeFileSync(join(workspaces, ".devspace", "brain", "digests", "2026-12-31.md"), "# 31 December\nHello.\n");
    const canonical = join(workspaces, ".devspace", "store", "shared");
    mkdirSync(canonical, { recursive: true });
    writeFileSync(join(canonical, "SKILL.md"), "---\nname: shared\ndescription: Shared.\n---\n");
    symlinkSync(canonical, join(workspaces, ".devspace", "skills", "shared"));
    const env: NodeJS.ProcessEnv = {
      OPENBOT_DEVSPACE: "1",
      OPENBOT_DEVSPACE_DATA: dataRoot,
      DEVSPACE_EXECUTION_MODE: "local",
      DEVSPACE_G3CODE_ENABLED: "0",
      DEVSPACE_WORKSPACES_DIR: workspaces,
      DEVSPACE_SKILLS_DIR: "/workspaces/.devspace/skills",
      DEVSPACE_BRAIN_DIR: "/workspaces/.devspace/brain",
      DEVSPACE_WORKSPACE_ROOT: "/workspaces",
      DEVSPACE_USER_NAME: "alice",
    };
    const config = readDevSpaceConfig(env);
    if (!config) throw new Error("config is missing");
    const host = await startDevSpaceHeadless({
      config,
      userDataPath: userData,
      home: dataRoot,
      environment: env,
    });
    if (!host) throw new Error("headless did not start");
    cleanups.push(() => host.close());
    expect(host.agent.name).toBe("Assistant");
    expect(host.agent.id.startsWith("agt_")).toBe(true);
    expect(host.skillCount).toBeGreaterThanOrEqual(2);
    expect(existsSync(join(host.agent.workspacePath, ".agents", "skills"))).toBe(true);
    expect(existsSync(join(host.agent.workspacePath, ".claude", "skills"))).toBe(true);
    expect(existsSync(join(userData, "devspace-setup-v1.json"))).toBe(true);
    expect(existsSync(join(userData, "devspace-mcp-v1.json"))).toBe(true);
    expect(existsSync(join(userData, "devspace-status-v1.json"))).toBe(true);
    const workspaceMcp = host.mcpServers.find((server) => server.name === "devspace_workspace");
    expect(workspaceMcp?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/workspace\/mcp$/);
    const authorization = workspaceMcp?.headers.find((header) => header.key.toLowerCase() === "authorization")?.value;
    const health = await fetch((workspaceMcp?.url ?? "").replace(/\/workspace\/mcp$/u, "/health"), {
      headers: authorization ? { authorization } : {},
    });
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, appId: "openbot" });
    expect(process.versions.electron).toBeUndefined();
    await host.close();
  });

  it("treats a process with OPENBOT_DEVSPACE_DATA as the instance owner", async () => {
    const dataRoot = directory();
    const paths = {
      dataRoot,
      userData: join(dataRoot, ".config", "OpenBot"),
      pidFile: join(dataRoot, "openbot.pid"),
    };
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      env: { ...process.env, OPENBOT_DEVSPACE_DATA: dataRoot },
      stdio: "ignore",
    });
    cleanups.push(() => {
      if (child.pid && pidAlive(child.pid)) child.kill("SIGKILL");
    });
    if (!child.pid) throw new Error("holder did not start");
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", reject);
    });
    expect(processBelongsToDataDir(child.pid, paths)).toBe(true);
    expect(runningDevSpacePid(paths)).toBe(child.pid);
    child.kill("SIGKILL");
  });

  it("does not treat bun-run ancestors as another instance", async () => {
    const dataRoot = directory();
    const userData = join(dataRoot, ".config", "OpenBot");
    const pidFile = join(dataRoot, "openbot.pid");
    const instancePath = join(import.meta.dirname, "instance.ts");
    const inner = `
      import { runningDevSpacePid } from ${JSON.stringify(instancePath)};
      const paths = ${JSON.stringify({ dataRoot, userData, pidFile })};
      process.stdout.write(JSON.stringify(runningDevSpacePid(paths)));
      process.exit(0);
    `;
    const outer = `
      const child = Bun.spawn([process.execPath, "-e", ${JSON.stringify(inner)}], {
        env: process.env,
        stdout: "pipe",
        stderr: "inherit",
      });
      const text = await new Response(child.stdout).text();
      await child.exited;
      process.stdout.write(text);
    `;
    const wrapper = spawn("bun", ["-e", outer], {
      env: { ...process.env, OPENBOT_DEVSPACE_DATA: dataRoot },
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(() => {
      if (wrapper.pid && pidAlive(wrapper.pid)) wrapper.kill("SIGKILL");
    });
    const stdout = await new Promise<string>((resolve, reject) => {
      let text = "";
      wrapper.stdout?.on("data", (chunk) => {
        text += String(chunk);
      });
      wrapper.once("error", reject);
      wrapper.once("close", (code) => {
        if (code === 0) resolve(text);
        else reject(new Error(`wrapper exited ${code}`));
      });
    });
    expect(stdout.trim()).toBe("null");
  });
});
