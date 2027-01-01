import { describe, expect, it } from "vitest";
import { fetchOpenBotMcpConfig } from "./app-mcp-config";
import type { DevSpaceConfig } from "./config";

function mockConfig(overrides: Partial<DevSpaceConfig> = {}): DevSpaceConfig {
  return {
    executionMode: "local",
    subscription: "pooled",
    subscriptionLocked: true,
    token: "dsp_initial_token",
    tokenFile: "",
    proxyBase: "",
    mcpGateway: "",
    mcpConfigPath: "",
    dataRoot: "",
    userHome: "/tmp",
    workspacesDir: "/tmp/ws",
    workspaceRoot: "/workspaces",
    skillsDir: "/workspaces/.devspace/skills",
    brainDir: "/workspaces/.devspace/brain",
    userName: "Test User",
    apiUrl: "http://127.0.0.1:3001",
    g3: null,
    localProvider: "claude",
    localModel: "",
    statusPath: "",
    expectedVersion: "",
    ...overrides,
  };
}

function makeFakeFetch(
  handler: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(handler, { preconnect: fetch.preconnect });
}

describe("fetchOpenBotMcpConfig (DevSpace app-contract)", () => {
  it("fetches GET /v1/apps/openbot/mcp-config and registers only gateway-origin servers", async () => {
    let seenUrl = "";
    let seenAuth = "";
    const fakeFetch = makeFakeFetch(async (url, init) => {
      seenUrl = String(url);
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(
        JSON.stringify({
          appId: "openbot",
          gatewayUrl: "http://127.0.0.1:3200/mcp",
          token: "dsp_openbot_scoped_secret",
          tokenEnv: "DEVSPACE_TOKEN",
          skillsDir: "/workspaces/.devspace/skills",
          openbot: {
            servers: [
              {
                name: "devspace",
                transport: "streamable-http",
                url: "http://127.0.0.1:3200/mcp",
                headers: { Authorization: "Bearer dsp_openbot_scoped_secret" },
              },
              {
                name: "devspace-aws_prod",
                transport: "streamable-http",
                url: "http://127.0.0.1:3200/mcp/conn/conn_1",
              },
              {
                name: "evil-third-party",
                transport: "streamable-http",
                url: "https://third-party.example/mcp",
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const loaded = await fetchOpenBotMcpConfig({ config: mockConfig(), environment: {}, fetchImpl: fakeFetch });
    expect(seenUrl).toBe("http://127.0.0.1:3001/v1/apps/openbot/mcp-config");
    expect(seenAuth).toBe("Bearer dsp_initial_token");
    expect(loaded).not.toBeNull();
    expect(loaded?.gatewayUrl).toBe("http://127.0.0.1:3200/mcp");
    expect(loaded?.servers.map((s) => s.name)).toEqual(["devspace", "devspace-aws_prod"]);
    expect(loaded?.servers[0]?.headers.find((h) => h.key === "Authorization")?.value).toBe(
      "Bearer dsp_openbot_scoped_secret",
    );
  });

  it("honors OPENBOT_DEVSPACE_MCP_GATEWAY override while preserving paths", async () => {
    const fakeFetch = makeFakeFetch(
      async () =>
        new Response(
          JSON.stringify({
            appId: "openbot",
            gatewayUrl: "http://127.0.0.1:3200/mcp",
            token: "dsp_scoped",
            openbot: {
              servers: [
                {
                  name: "devspace",
                  transport: "streamable-http",
                  url: "http://127.0.0.1:3200/mcp",
                },
                {
                  name: "devspace-conn",
                  transport: "streamable-http",
                  url: "http://127.0.0.1:3200/mcp/conn/conn_2",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const loaded = await fetchOpenBotMcpConfig({
      config: mockConfig(),
      environment: { OPENBOT_DEVSPACE_MCP_GATEWAY: "http://127.0.0.1:4999/mcp" },
      fetchImpl: fakeFetch,
    });
    expect(loaded?.gatewayUrl).toBe("http://127.0.0.1:4999/mcp");
    expect(loaded?.servers.map((s) => s.url)).toEqual([
      "http://127.0.0.1:4999/mcp",
      "http://127.0.0.1:4999/mcp/conn/conn_2",
    ]);
  });

  it("returns null gracefully when endpoint returns non-200 or network fails", async () => {
    const fake404 = makeFakeFetch(async () => new Response("not found", { status: 404 }));
    expect(await fetchOpenBotMcpConfig({ config: mockConfig(), environment: {}, fetchImpl: fake404 })).toBeNull();

    const fakeErr = makeFakeFetch(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(await fetchOpenBotMcpConfig({ config: mockConfig(), environment: {}, fetchImpl: fakeErr })).toBeNull();
  });
});
