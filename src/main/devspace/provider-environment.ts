import type { ProviderEnvironmentProvider } from "@openbot/contracts/ipc";
import { registerSecretValue } from "@openbot/logging";
import { claudeProxyBase, codexProxyBase, readDevSpaceConfig } from "./config";

const CLAUDE_ALTERNATE_ROUTES = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_GATEWAY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_MANTLE",
] as const;

export function mergeDevSpaceProviderEnvironment(
  provider: ProviderEnvironmentProvider | string,
  stored: Readonly<Record<string, string>>,
  environment: NodeJS.ProcessEnv = process.env,
): Readonly<Record<string, string>> {
  const config = readDevSpaceConfig(environment);
  if (!config) return stored;
  if (config.executionMode === "local") {
    const result: Record<string, string> = { ...stored };
    const names =
      provider === "claude"
        ? ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL"]
        : provider === "codex"
          ? ["OPENAI_API_KEY", "OPENAI_BASE_URL"]
          : [];
    for (const name of names) {
      const value = environment[name]?.trim();
      if (value && result[name] === undefined) {
        if (!name.endsWith("_BASE_URL")) registerSecretValue(value);
        result[name] = value;
      }
    }
    if (provider === "claude") {
      const directory = environment.CLAUDE_CONFIG_DIR?.trim();
      if (directory) result.CLAUDE_CONFIG_DIR = directory;
    }
    if (provider === "codex") {
      const directory = environment.CODEX_HOME?.trim();
      if (directory) result.CODEX_HOME = directory;
    }
    return result;
  }
  if (!config.proxyBase || !config.token) return stored;
  if (provider === "claude") {
    const disabled = Object.fromEntries(CLAUDE_ALTERNATE_ROUTES.map((name) => [name, ""]));
    return {
      ...stored,
      ...disabled,
      ANTHROPIC_BASE_URL: claudeProxyBase(config.proxyBase),
      ANTHROPIC_AUTH_TOKEN: config.token,
      ANTHROPIC_API_KEY: "",
    };
  }
  if (provider === "codex") {
    return {
      ...stored,
      OPENAI_BASE_URL: codexProxyBase(config.proxyBase),
      OPENAI_API_KEY: config.token,
    };
  }
  return stored;
}
