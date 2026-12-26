import { DEVSPACE_ASSISTANT_APP_NAME, DEVSPACE_ASSISTANT_APP_SLUG } from "./brand";

export const DEVSPACE_CONTRACT_VERSION = 1;

export const DEVSPACE_RELEASE = {
  schemaVersion: 1,
  appId: "openbot",
  name: DEVSPACE_ASSISTANT_APP_NAME,
  displayName: DEVSPACE_ASSISTANT_APP_NAME,
  brandSlug: DEVSPACE_ASSISTANT_APP_SLUG,
  version: "0.96.5-devspace.2",
  upstreamVersion: "0.96.5",
  overlayVersion: "2.0.0",
  channel: "stable",
  repository: "https://github.com/abdelrahmangasser555/openbot",
  branch: "devspace",
  image: "ghcr.io/abdelrahmangasser555/openbot",
  contractVersion: DEVSPACE_CONTRACT_VERSION,
  supportedExecutionModes: ["remote", "local"],
  capabilities: [
    "pooled-ai-proxy",
    "personal-subscription",
    "shared-workspaces",
    "g3code-mcp",
    "g3code-auto-wake",
    "graceful-stop",
  ],
  updates: {
    managedBy: "devspace-admin-releases",
    channels: ["stable", "beta", "canary"],
    preserveData: true,
    rollback: "stop-select-previous-version-start",
  },
  launch: {
    window: "separate-managed-window",
    enableEnvironment: { OPENBOT_DEVSPACE: "1" },
    start: ["bun", "scripts/devspace/start.ts"],
    stop: ["bun", "scripts/devspace/stop.ts"],
    health: ["bun", "scripts/devspace/status.ts", "--json"],
    packagedArguments: ["--user-data-dir={dataRoot}/.config/OpenBot"],
    statusFile: "{dataRoot}/.config/OpenBot/devspace-status-v1.json",
    stopSignal: "SIGTERM",
    stopTimeoutSeconds: 30,
    healthMaxAgeSeconds: 10,
  },
} as const;

export function assertDevSpaceRelease(expectedVersion: string): void {
  if (expectedVersion && expectedVersion !== DEVSPACE_RELEASE.version)
    throw new Error(
      `DevSpace expected ${DEVSPACE_ASSISTANT_APP_NAME} ${expectedVersion}, but this build is ${DEVSPACE_RELEASE.version}.`,
    );
}
